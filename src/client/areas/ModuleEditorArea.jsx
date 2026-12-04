import { useEffect, useMemo, useRef, useState } from 'react';
import { api, get, post, put, del } from '../api.js';
import { newModule, newMap, newPage, newId, toFiles } from '../../shared/module-format.js';
import MapCanvas from '../components/MapCanvas.jsx';
import Markdown from '../components/Markdown.jsx';

export default function ModuleEditorArea({ ruleSet: rs, session }) {
  const [list, setList] = useState(null);
  const [mod, setMod] = useState(null); // {id, version, ruleSetId, data}
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState(null); // {type: 'map'|'story'|'module', id}
  const [error, setError] = useState(null);
  const [images, setImages] = useState([]);
  const [report, setReport] = useState(null); // the last Foundry import's result
  const [busy, setBusy] = useState(null);
  const zipInput = useRef(null);

  const refresh = async () => setList((await get('/modules')).modules);
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
    get('/library/all?kind=image').then((r) => setImages(r.assets)).catch(() => {});
  }, []);

  const open = async (id) => {
    if (dirty && !confirm('Leave without saving?')) return;
    setError(null);
    const m = await get(`/modules/${id}`);
    setMod(m);
    setDirty(false);
    setSel({ type: 'module' });
  };
  const create = async () => {
    const name = prompt('Module name');
    if (!name) return;
    try {
      const m = await post('/modules', { data: newModule({ name, ruleSet: rs, author: session.user.name }) });
      await refresh();
      setMod(m); setDirty(false); setSel({ type: 'module' });
    } catch (e) { setError(e.message); }
  };
  const importZip = async (file) => {
    if (!file) return;
    if (dirty && !confirm('Leave without saving?')) return;
    setError(null); setReport(null);
    setBusy(`Importing ${file.name}…`);
    try {
      const r = await api('POST', `/import/foundry?ruleSet=${encodeURIComponent(rs.id)}`, file, { raw: true, headers: { 'Content-Type': 'application/zip' } });
      setReport({ ...r, file: file.name });
      await refresh();
      get('/library/all?kind=image').then((x) => setImages(x.assets)).catch(() => {});
      if (r.module) { setMod(await get(`/modules/${r.module.id}`)); setDirty(false); setSel({ type: 'module' }); }
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };
  const save = async () => {
    setError(null);
    try {
      const m = await put(`/modules/${mod.id}`, { data: mod.data, version: mod.version });
      setMod(m); setDirty(false); refresh();
    } catch (e) { setError(e.message); }
  };
  const change = (fn) => { setMod((m) => ({ ...m, data: fn(structuredClone(m.data)) })); setDirty(true); };
  const remove = async () => {
    if (!confirm(`Delete the module ${mod.data.manifest.name}? This cannot be undone.`)) return;
    await del(`/modules/${mod.id}`);
    setMod(null); setSel(null); setDirty(false); refresh();
  };
  const exportFiles = async () => {
    // The module format as files, bundled into one JSON download: {format, files: {path: text}}.
    const ids = new Set(mod.data.maps.flatMap((m) => m.tokens.map((t) => t.entry?.id).filter(Boolean)));
    const entries = [];
    for (const id of ids) {
      try { const e = await get(`/datasets/${encodeURIComponent(mod.ruleSetId)}/entry/${id}`); entries.push({ id: e.id, kind: e.kind, data: e.data }); } catch { /* gone */ }
    }
    const blob = new Blob([JSON.stringify({ format: 'simplevtt.module/1', files: toFiles(mod.data, entries) }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${mod.data.manifest.name.replace(/[^\w.-]+/g, '-')}.module.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const modRs = mod && rs?.id === mod.ruleSetId ? rs : null;
  const map = sel?.type === 'map' ? mod?.data.maps.find((m) => m.id === sel.id) : null;
  const page = sel?.type === 'story' ? mod?.data.story.find((p) => p.id === sel.id) : null;

  return (
    <div className="split">
      <aside className="sidebar">
        <h4>Modules</h4>
        {list?.map((m) => (
          <button key={m.id} className={mod?.id === m.id ? 'side-item active' : 'side-item'} onClick={() => open(m.id)}>
            <span>{m.name}</span>
          </button>
        ))}
        <div className="row" style={{ padding: '6px 14px', gap: 6 }}>
          <button className="btn" onClick={create} disabled={!rs || !!busy}>New module</button>
          <button className="btn" onClick={() => zipInput.current.click()} disabled={!rs || !!busy} title="A Foundry VTT module's ZIP file: its scenes, journals, actors and items">Import Foundry…</button>
          <input ref={zipInput} type="file" accept=".zip,application/zip" hidden onChange={(e) => { importZip(e.target.files[0]); e.target.value = ''; }} />
        </div>
        {mod && (
          <>
            <h4>{mod.data.manifest.name}</h4>
            <button className={sel?.type === 'module' ? 'side-item active' : 'side-item'} onClick={() => setSel({ type: 'module' })}><span>Manifest</span></button>
            <h4>Maps</h4>
            {mod.data.maps.map((m) => (
              <button key={m.id} className={sel?.id === m.id ? 'side-item active' : 'side-item'} onClick={() => setSel({ type: 'map', id: m.id })}>
                <span>{m.name}</span><span className="muted">{m.tokens.length ? `${m.tokens.length} tokens` : ''}</span>
              </button>
            ))}
            <div style={{ padding: '2px 14px' }}>
              <button className="btn small" onClick={() => { const m = newMap(`Map ${mod.data.maps.length + 1}`); change((d) => { d.maps.push(m); return d; }); setSel({ type: 'map', id: m.id }); }}>+ Map</button>
            </div>
            <h4>Story</h4>
            {mod.data.story.map((p) => (
              <button key={p.id} className={sel?.id === p.id ? 'side-item active' : 'side-item'} onClick={() => setSel({ type: 'story', id: p.id })}><span>{p.title}</span></button>
            ))}
            <div style={{ padding: '2px 14px' }}>
              <button className="btn small" onClick={() => { const p = newPage(`Page ${mod.data.story.length + 1}`); change((d) => { d.story.push(p); return d; }); setSel({ type: 'story', id: p.id }); }}>+ Story page</button>
            </div>
          </>
        )}
      </aside>
      <section className="content" style={map ? { padding: 0, display: 'flex', flexDirection: 'column' } : undefined}>
        {mod && (
          <div className="row module-bar" style={map ? { padding: '10px 14px', borderBottom: '1px solid var(--line)' } : { marginBottom: 12 }}>
            <strong className="grow">{mod.data.manifest.name} {dirty && <span className="muted">(unsaved)</span>}</strong>
            {error && <span className="bad">{error}</span>}
            <button className="btn" onClick={exportFiles}>Export</button>
            <button className="btn primary" disabled={!dirty} onClick={save}>Save</button>
          </div>
        )}
        {!mod && (
          <div className="placeholder">
            <h2>Module Editor</h2>
            <p>Make a module, then add maps (Player and GM images, grid, hot spots, token placements) and story pages. Modules are saved in the V02 module format, which follows Foundry VTT's Adventure.</p>
            <p>To bring in a Foundry VTT module, choose <strong>Import Foundry…</strong> and pick the module's ZIP. Its scenes become maps,
              its journals story pages, and its actors and items Data Set entries, mapped by the {rs?.name ?? ''} Rule Set.</p>
            {error && <div className="card bad">{error}</div>}
          </div>
        )}
        {busy && <div className="card">{busy} Large modules take a while.</div>}
        {report && <ImportReport report={report} onClose={() => setReport(null)} />}
        {mod && sel?.type === 'module' && <ManifestEditor mod={mod} change={change} onDelete={remove} />}
        {mod && map && <MapEditor key={map.id} map={map} mod={mod} rs={modRs} images={images}
          change={(fn) => change((d) => { const i = d.maps.findIndex((m) => m.id === map.id); d.maps[i] = fn(d.maps[i]); return d; })}
          onDelete={() => { if (confirm(`Delete the map ${map.name}?`)) { change((d) => { d.maps = d.maps.filter((m) => m.id !== map.id); return d; }); setSel({ type: 'module' }); } }} />}
        {mod && page && <PageEditor key={page.id} page={page}
          change={(fn) => change((d) => { const i = d.story.findIndex((p) => p.id === page.id); d.story[i] = fn(d.story[i]); return d; })}
          onDelete={() => { change((d) => { d.story = d.story.filter((p) => p.id !== page.id); return d; }); setSel({ type: 'module' }); }} />}
      </section>
    </div>
  );
}

function ImportReport({ report: r, onClose }) {
  const c = r.counts;
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row"><strong className="grow">Imported {r.file}</strong><button className="btn small" onClick={onClose}>✕</button></div>
      <p style={{ margin: '6px 0' }}>
        {c.maps} map{c.maps === 1 ? '' : 's'}, {c.story} story page{c.story === 1 ? '' : 's'}, {c.entries} Data Set entr{c.entries === 1 ? 'y' : 'ies'} and {c.assets} image{c.assets === 1 ? '' : 's'}
        {r.module ? <> in the module <strong>{r.module.name}</strong></> : ''}. The images are in the Assets folder "{r.folder?.name}"
        {c.skipped ? `; ${c.skipped} roll tables, playlists, macros or cards were left out` : ''}.
      </p>
      {r.warnings.length > 0 && (
        <details>
          <summary className="muted">{r.warnings.length} note{r.warnings.length === 1 ? '' : 's'} about what did not come across</summary>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>{r.warnings.map((w, i) => <li key={i} className="muted">{w}</li>)}</ul>
        </details>
      )}
    </div>
  );
}

function ManifestEditor({ mod, change, onDelete }) {
  const m = mod.data.manifest;
  const set = (k) => (e) => change((d) => { d.manifest[k] = e.target.value; return d; });
  return (
    <div className="form" style={{ maxWidth: 640 }}>
      <label className="field"><span className="label">Name</span><input value={m.name} onChange={set('name')} /></label>
      <label className="field"><span className="label">Version</span><input value={m.version} onChange={set('version')} /></label>
      <label className="field"><span className="label">Author</span><input value={m.author} onChange={set('author')} /></label>
      <div className="field"><span className="label">Rule Set</span><span style={{ paddingTop: 6 }}>{m.ruleSet.id} {m.ruleSet.version}</span></div>
      <div className="field"><span className="label">Contents</span><span style={{ paddingTop: 6 }}>{mod.data.maps.length} maps, {mod.data.story.length} story pages</span></div>
      <div><button className="btn" onClick={onDelete}>Delete module</button></div>
    </div>
  );
}

function ImagePicker({ value, images, onChange }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">None</option>
      {images.map((a) => <option key={a.id} value={a.id}>{a.name}{a.width ? ` (${a.width}×${a.height})` : ''}</option>)}
    </select>
  );
}

const TOOLS = [['select', 'Select and move'], ['hotspot', 'Draw hot spot'], ['token', 'Place token']];

function MapEditor({ map, mod, rs, images, change, onDelete }) {
  const [tool, setTool] = useState('select');
  const [showGm, setShowGm] = useState(true);
  const [picked, setPicked] = useState(null); // {type: 'hotspot'|'token', id}
  const [placeEntry, setPlaceEntry] = useState('');
  const [entries, setEntries] = useState([]);
  const tokenKinds = rs ? Object.keys(rs.kinds).filter((k) => rs.kinds[k].token) : [];

  useEffect(() => {
    if (!rs) return;
    Promise.all(tokenKinds.map((k) => get(`/datasets/${encodeURIComponent(rs.id)}/${k}`).then((r) => r.entries)))
      .then((all) => setEntries(all.flat())).catch(() => {});
  }, [rs?.id]);

  const imageUrl = (id) => images.find((a) => a.id === id)?.url ?? (id ? `/api/assets/${id}/file` : null);
  const src = imageUrl(showGm && map.gm ? map.gm : map.player);
  const tokens = useMemo(() => map.tokens.map((t, i) => {
    const e = entries.find((x) => x.id === t.entry?.id);
    return { ...t, name: t.name || e?.title || 'Token', movable: tool === 'select', color: t.hidden ? '#8d94a5' : ['#ef6f6c', '#d8a24a', '#6aa8e8', '#6cc48a'][i % 4] };
  }), [map.tokens, entries, tool]);
  const setGrid = (k) => (e) => change((m) => { m.grid[k] = Number(e.target.value); return m; });
  const hotspot = picked?.type === 'hotspot' ? map.hotspots.find((h) => h.id === picked.id) : null;
  const token = picked?.type === 'token' ? map.tokens.find((t) => t.id === picked.id) : null;

  const place = (cell) => {
    if (!placeEntry) return;
    const e = entries.find((x) => x.id === placeEntry);
    const t = { id: newId(), name: '', entry: { kind: e.kind, id: e.id }, x: cell.x, y: cell.y, size: 1, hidden: !rs.kinds[e.kind].players };
    change((m) => { m.tokens.push(t); return m; });
    setPicked({ type: 'token', id: t.id });
  };

  return (
    <div className="map-editor">
      <div className="map-editor-bar">
        <input value={map.name} onChange={(e) => change((m) => { m.name = e.target.value; return m; })} style={{ width: 180 }} />
        <label>Player image <ImagePicker value={map.player} images={images} onChange={(v) => change((m) => { m.player = v; return m; })} /></label>
        <label>GM image <ImagePicker value={map.gm} images={images} onChange={(v) => change((m) => { m.gm = v; return m; })} /></label>
        <label>Cell px <input type="number" min={4} max={1000} step={0.5} value={map.grid.size} onChange={setGrid('size')} /></label>
        <label>Offset <input type="number" step={0.5} value={map.grid.offsetX} onChange={setGrid('offsetX')} /> <input type="number" step={0.5} value={map.grid.offsetY} onChange={setGrid('offsetY')} /></label>
        <label>Feet <input type="number" min={0.1} value={map.grid.feet} onChange={setGrid('feet')} /></label>
        {images.length === 0 && <span className="muted">Upload map images in Assets first.</span>}
      </div>
      <div className="map-editor-body">
        <div className="map-host">
          <MapCanvas src={src} grid={map.grid} tokens={tokens} hotspots={map.hotspots} selected={picked?.id}
            onTokenDrop={(id, x, y) => change((m) => { const t = m.tokens.find((z) => z.id === id); t.x = x; t.y = y; return m; })}
            onTokenClick={(t) => setPicked({ type: 'token', id: t.id })}
            onCellClick={(cell) => {
              if (tool === 'token') return place(cell);
              const h = map.hotspots.find((z) => cell.x >= z.x && cell.x < z.x + z.w && cell.y >= z.y && cell.y < z.y + z.h);
              setPicked(h ? { type: 'hotspot', id: h.id } : null);
            }}
            onCellDrag={tool === 'hotspot' ? (r) => {
              const h = { id: newId(), ...r, title: `Hot spot ${map.hotspots.length + 1}`, text: '', story: null, players: false };
              change((m) => { m.hotspots.push(h); return m; });
              setPicked({ type: 'hotspot', id: h.id });
            } : undefined} />
          <div className="map-toolbar">
            {TOOLS.map(([id, label]) => <button key={id} className={tool === id ? 'btn small primary' : 'btn small'} onClick={() => setTool(id)}>{label}</button>)}
            {tool === 'token' && (
              <select value={placeEntry} onChange={(e) => setPlaceEntry(e.target.value)}>
                <option value="">Pick from the Data Set…</option>
                {entries.map((e) => <option key={e.id} value={e.id}>{e.title} ({rs.kinds[e.kind].label})</option>)}
              </select>
            )}
            {map.gm && <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={showGm} onChange={(e) => setShowGm(e.target.checked)} /> GM image</label>}
            <span className="muted">{tool === 'hotspot' ? 'Drag over cells' : tool === 'token' ? 'Click a cell' : 'Drag tokens; drag the map to pan'}</span>
          </div>
        </div>
        <aside className="sidebar map-side">
          {hotspot && (
            <div className="form">
              <h3>Hot spot</h3>
              <input value={hotspot.title} placeholder="Title" onChange={(e) => change((m) => { m.hotspots.find((h) => h.id === hotspot.id).title = e.target.value; return m; })} />
              <textarea value={hotspot.text} placeholder="What the GM reads or shows here" onChange={(e) => change((m) => { m.hotspots.find((h) => h.id === hotspot.id).text = e.target.value; return m; })} />
              <label className="row" style={{ gap: 6 }}>Story page
                <select value={hotspot.story ?? ''} onChange={(e) => change((m) => { m.hotspots.find((h) => h.id === hotspot.id).story = e.target.value || null; return m; })}>
                  <option value="">None</option>
                  {mod.data.story.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              </label>
              <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={hotspot.players} onChange={(e) => change((m) => { m.hotspots.find((h) => h.id === hotspot.id).players = e.target.checked; return m; })} /> Players see it</label>
              <div className="muted">Cells {hotspot.x},{hotspot.y} · {hotspot.w}×{hotspot.h}</div>
              <button className="btn small" onClick={() => { change((m) => { m.hotspots = m.hotspots.filter((h) => h.id !== hotspot.id); return m; }); setPicked(null); }}>Delete hot spot</button>
            </div>
          )}
          {token && (
            <div className="form">
              <h3>Token</h3>
              <div className="muted">{entries.find((e) => e.id === token.entry?.id)?.title ?? 'No Data Set entry'}</div>
              <input value={token.name} placeholder="Name on the map (blank: the entry's)" onChange={(e) => change((m) => { m.tokens.find((t) => t.id === token.id).name = e.target.value; return m; })} />
              <label className="row" style={{ gap: 6 }}>Size (cells) <input type="number" min={1} max={10} value={token.size} onChange={(e) => change((m) => { m.tokens.find((t) => t.id === token.id).size = Number(e.target.value) || 1; return m; })} /></label>
              <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={token.hidden} onChange={(e) => change((m) => { m.tokens.find((t) => t.id === token.id).hidden = e.target.checked; return m; })} /> Hidden from Players</label>
              <button className="btn small" onClick={() => { change((m) => { m.tokens = m.tokens.filter((t) => t.id !== token.id); return m; }); setPicked(null); }}>Remove token</button>
            </div>
          )}
          {!hotspot && !token && (
            <>
              <h3>{map.name}</h3>
              <p className="muted">{map.hotspots.length} hot spots, {map.tokens.length} tokens. Click one to edit it.</p>
              {!rs && <p className="bad">Pick this module's Rule Set ({mod.ruleSetId}) at the top to place tokens.</p>}
              <button className="btn small" onClick={onDelete}>Delete map</button>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

function PageEditor({ page, change, onDelete }) {
  return (
    <div className="editor" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <div className="form">
        <input value={page.title} onChange={(e) => change((p) => ({ ...p, title: e.target.value }))} style={{ fontSize: 16 }} />
        <textarea className="code" style={{ minHeight: 420 }} value={page.text} placeholder="Markdown: # headings, **bold**, *italic*, - lists"
          onChange={(e) => change((p) => ({ ...p, text: e.target.value }))} />
        <div><button className="btn small" onClick={onDelete}>Delete page</button></div>
      </div>
      <div className="card"><h2>{page.title}</h2><Markdown text={page.text} /></div>
    </div>
  );
}
