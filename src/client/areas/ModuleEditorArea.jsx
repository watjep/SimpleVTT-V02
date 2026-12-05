import { useEffect, useMemo, useRef, useState } from 'react';
import { api, get, post, put, del } from '../api.js';
import { newModule, newMap, newPage, newTable, newPlaylist, newId, toFiles, resultsToText, textToResults } from '../../shared/module-format.js';
import MapCanvas from '../components/MapCanvas.jsx';
import Markdown from '../components/Markdown.jsx';
import TextImport from '../components/TextImport.jsx';

export default function ModuleEditorArea({ ruleSet: rs, session }) {
  const [list, setList] = useState(null);
  const [mod, setMod] = useState(null); // {id, version, ruleSetId, data}
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState(null); // {type: 'map'|'story'|'module', id}
  const [error, setError] = useState(null);
  const [images, setImages] = useState([]);
  const [audio, setAudio] = useState([]);
  const [report, setReport] = useState(null); // the last Foundry import's result
  const [busy, setBusy] = useState(null);
  const [textImport, setTextImport] = useState(false);
  const zipInput = useRef(null);

  const refresh = async () => setList((await get('/modules')).modules);
  useEffect(() => {
    refresh().catch((e) => setError(e.message));
    get('/library/all?kind=image').then((r) => setImages(r.assets)).catch(() => {});
    get('/library/all?kind=audio').then((r) => setAudio(r.assets)).catch(() => {});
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
      get('/library/all?kind=audio').then((x) => setAudio(x.assets)).catch(() => {});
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
  const table = sel?.type === 'table' ? mod?.data.tables?.find((t) => t.id === sel.id) : null;
  const playlist = sel?.type === 'playlist' ? mod?.data.playlists?.find((p) => p.id === sel.id) : null;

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
          <button className="btn" onClick={() => { if (dirty && !confirm('Leave without saving?')) return; setTextImport(true); }} disabled={!rs || !!busy} title="A paste, a webpage or a PDF; with AI, Claude sorts it into chapters, rooms and creatures">Import text…</button>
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
            <h4>Roll tables</h4>
            {(mod.data.tables ?? []).map((t) => (
              <button key={t.id} className={sel?.id === t.id ? 'side-item active' : 'side-item'} onClick={() => setSel({ type: 'table', id: t.id })}>
                <span>{t.name}</span><span className="muted">{t.formula}</span>
              </button>
            ))}
            <div style={{ padding: '2px 14px' }}>
              <button className="btn small" onClick={() => { const t = newTable(`Table ${(mod.data.tables ?? []).length + 1}`); change((d) => { d.tables = [...(d.tables ?? []), t]; return d; }); setSel({ type: 'table', id: t.id }); }}>+ Roll table</button>
            </div>
            <h4>Playlists</h4>
            {(mod.data.playlists ?? []).map((p) => (
              <button key={p.id} className={sel?.id === p.id ? 'side-item active' : 'side-item'} onClick={() => setSel({ type: 'playlist', id: p.id })}>
                <span>{p.name}</span><span className="muted">{p.sounds.length} sound{p.sounds.length === 1 ? '' : 's'}</span>
              </button>
            ))}
            <div style={{ padding: '2px 14px' }}>
              <button className="btn small" onClick={() => { const p = newPlaylist(`Playlist ${(mod.data.playlists ?? []).length + 1}`); change((d) => { d.playlists = [...(d.playlists ?? []), p]; return d; }); setSel({ type: 'playlist', id: p.id }); }}>+ Playlist</button>
            </div>
          </>
        )}
      </aside>
      {textImport && rs ? (
        <section className="content">
          <TextImport rs={rs} onClose={() => setTextImport(false)} onCreated={async (r) => {
            setTextImport(false);
            setReport({ file: 'text', counts: { maps: r.counts.maps ?? 0, story: r.counts.story, entries: r.counts.entries, assets: r.stored ?? 0, skipped: 0 }, warnings: r.warnings, module: r.module, folder: r.folder });
            await refresh();
            get('/library/all?kind=image').then((x) => setImages(x.assets)).catch(() => {});
            setMod(await get(`/modules/${r.module.id}`)); setDirty(false); setSel({ type: 'module' });
          }} />
        </section>
      ) : (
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
            <p>To start from an adventure's text, choose <strong>Import text…</strong>: paste it, give a webpage's address, or open a PDF.
              Headings split it into story pages; with AI (when the server has an Anthropic API key), Claude sorts it into chapters, rooms and
              creatures, and reads stat blocks into Data Set entries. You check everything before the module is made.</p>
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
        {mod && table && <TableEditor key={table.id} table={table}
          change={(fn) => change((d) => { const i = d.tables.findIndex((t) => t.id === table.id); d.tables[i] = fn(d.tables[i]); return d; })}
          onDelete={() => { change((d) => { d.tables = d.tables.filter((t) => t.id !== table.id); return d; }); setSel({ type: 'module' }); }} />}
        {mod && playlist && <PlaylistEditor key={playlist.id} playlist={playlist} audio={audio}
          change={(fn) => change((d) => { const i = d.playlists.findIndex((p) => p.id === playlist.id); d.playlists[i] = fn(d.playlists[i]); return d; })}
          onDelete={() => { change((d) => { d.playlists = d.playlists.filter((p) => p.id !== playlist.id); return d; }); setSel({ type: 'module' }); }} />}
      </section>
      )}
    </div>
  );
}

function ImportReport({ report: r, onClose }) {
  const c = r.counts;
  return (
    <div className="card" style={{ marginBottom: 12 }}>
      <div className="row"><strong className="grow">Imported {r.file}</strong><button className="btn small" onClick={onClose}>✕</button></div>
      <p style={{ margin: '6px 0' }}>
        {c.maps} map{c.maps === 1 ? '' : 's'}, {c.story} story page{c.story === 1 ? '' : 's'}, {c.tables ? `${c.tables} roll table${c.tables === 1 ? '' : 's'}, ` : ''}{c.playlists ? `${c.playlists} playlist${c.playlists === 1 ? '' : 's'}, ` : ''}{c.entries} Data Set entr{c.entries === 1 ? 'y' : 'ies'} and {c.assets} file{c.assets === 1 ? '' : 's'}
        {r.module ? <> in the module <strong>{r.module.name}</strong></> : ''}{r.folder ? `. The files are in the Assets folder "${r.folder.name}"` : ''}
        {c.skipped ? `; ${c.skipped} macros or cards were left out` : ''}.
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
      <div className="field"><span className="label">Contents</span><span style={{ paddingTop: 6 }}>{mod.data.maps.length} maps, {mod.data.story.length} story pages, {(mod.data.tables ?? []).length} roll tables, {(mod.data.playlists ?? []).length} playlists</span></div>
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

const TOOLS = [['select', 'Select and move'], ['hotspot', 'Draw hot spot'], ['token', 'Place token'], ['wall', 'Draw walls'], ['light', 'Place light']];

/** Distance from a point to a segment. */
const toSegment = (p, w) => {
  const dx = w.x2 - w.x1, dy = w.y2 - w.y1, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p.x - w.x1) * dx + (p.y - w.y1) * dy) / len)) : 0;
  return Math.hypot(p.x - (w.x1 + t * dx), p.y - (w.y1 + t * dy));
};

function MapEditor({ map, mod, rs, images, change, onDelete }) {
  const [tool, setTool] = useState('select');
  const [showGm, setShowGm] = useState(true);
  const [picked, setPicked] = useState(null); // {type: 'hotspot'|'token'|'wall'|'light', id}
  const [draft, setDraft] = useState(null); // the loose end of the wall being drawn, in map pixels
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
  const walls = map.walls ?? [], lights = map.lights ?? [];
  const wall = picked?.type === 'wall' ? walls.find((w) => w.id === picked.id) : null;
  const light = picked?.type === 'light' ? lights.find((l) => l.id === picked.id) : null;
  // Wall ends snap to grid corners and cell middles; Shift places them freely.
  const snap = (p, free) => {
    if (free) return { x: Math.round(p.x), y: Math.round(p.y) };
    const g = map.grid, h = g.size / 2;
    return { x: Math.round((Math.round((p.x - g.offsetX) / h) * h + g.offsetX) * 10) / 10, y: Math.round((Math.round((p.y - g.offsetY) / h) * h + g.offsetY) * 10) / 10 };
  };
  const lighting = useMemo(() => ({ on: false, gm: true, dark: !!map.dark, bounce: map.bounce, walls, lights, doors: {}, viewers: [],
    edit: { draft: tool === 'wall' ? draft : null, selected: picked?.id, snap: (p) => snap(p) } }), [map, draft, tool, picked]);
  useEffect(() => {
    const key = (e) => { if (e.key === 'Escape') setDraft(null); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => { if (tool !== 'wall') setDraft(null); }, [tool]);
  const clickPoint = (p, e) => {
    if (tool === 'wall') {
      const q = snap(p, e.shiftKey);
      if (draft && (draft.x !== q.x || draft.y !== q.y)) {
        const w = { id: newId(), x1: draft.x, y1: draft.y, x2: q.x, y2: q.y, door: false };
        change((m) => { m.walls = [...(m.walls ?? []), w]; return m; });
        setDraft(q);
      } else setDraft(draft ? null : q); // clicking the loose end again finishes the wall
      return true;
    }
    if (tool === 'light') {
      const l = { id: newId(), x: Math.round(p.x), y: Math.round(p.y), bright: 20, dim: 20 };
      change((m) => { m.lights = [...(m.lights ?? []), l]; return m; });
      setPicked({ type: 'light', id: l.id });
      return true;
    }
    if (tool === 'select') {
      const reach = map.grid.size * 0.3;
      const l = lights.find((x) => Math.hypot(x.x - p.x, x.y - p.y) <= reach);
      if (l) { setPicked({ type: 'light', id: l.id }); return true; }
      const w = walls.reduce((best, x) => { const d = toSegment(p, x); return d <= reach && (!best || d < best.d) ? { w: x, d } : best; }, null);
      if (w) { setPicked({ type: 'wall', id: w.w.id }); return true; }
    }
    return false;
  };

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
          <MapCanvas src={src} grid={map.grid} tokens={tokens} hotspots={map.hotspots} lighting={lighting} selected={picked?.id}
            onTokenDrop={(id, x, y) => change((m) => { const t = m.tokens.find((z) => z.id === id); t.x = x; t.y = y; return m; })}
            onTokenClick={(t) => setPicked({ type: 'token', id: t.id })}
            onCellClick={(cell, e, p) => {
              if (tool === 'token') return place(cell);
              if (p && clickPoint(p, e)) return;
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
            <label className="row" style={{ gap: 4 }} title="Only lights and darkvision show on a dark map"><input type="checkbox" checked={!!map.dark} onChange={(e) => change((m) => { m.dark = e.target.checked; return m; })} /> Dark map</label>
            {map.dark && <label className="row" style={{ gap: 4 }} title="Light bounced off walls: a soft glow near lit walls and around corners. Looks only; it never shows Players more.">Bounce <input type="range" min={0} max={100} step={5} value={map.bounce ?? 50} onChange={(e) => change((m) => { m.bounce = Number(e.target.value); return m; })} /> {map.bounce ?? 50}%</label>}
            <span className="muted">{tool === 'hotspot' ? 'Drag over cells' : tool === 'token' ? 'Click a cell'
              : tool === 'wall' ? (draft ? 'Click the next corner; click the last one again or press Esc to finish' : 'Click where a wall starts (Shift: off the grid)')
              : tool === 'light' ? 'Click where a light is' : 'Drag tokens; click walls and lights to edit them'}</span>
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
          {wall && (
            <div className="form">
              <h3>{wall.door ? 'Door' : 'Wall'}</h3>
              <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={wall.door} onChange={(e) => change((m) => { m.walls.find((w) => w.id === wall.id).door = e.target.checked; return m; })} /> A door (opens at the table)</label>
              <div className="muted">From {Math.round(wall.x1)},{Math.round(wall.y1)} to {Math.round(wall.x2)},{Math.round(wall.y2)} px</div>
              <button className="btn small" onClick={() => { change((m) => { m.walls = m.walls.filter((w) => w.id !== wall.id); return m; }); setPicked(null); }}>Delete wall</button>
            </div>
          )}
          {light && (
            <div className="form">
              <h3>Light</h3>
              <label className="row" style={{ gap: 6 }}>Bright (ft.) <input type="number" min={0} max={1000} value={light.bright} onChange={(e) => change((m) => { m.lights.find((l) => l.id === light.id).bright = Math.max(0, Number(e.target.value) || 0); return m; })} /></label>
              <label className="row" style={{ gap: 6 }}>Dim beyond (ft.) <input type="number" min={0} max={1000} value={light.dim} onChange={(e) => change((m) => { m.lights.find((l) => l.id === light.id).dim = Math.max(0, Number(e.target.value) || 0); return m; })} /></label>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={!!light.color} onChange={(e) => change((m) => { m.lights.find((l) => l.id === light.id).color = e.target.checked ? '#ff9a3c' : null; return m; })} /> Colored
                {light.color && <input type="color" value={light.color} onChange={(e) => change((m) => { m.lights.find((l) => l.id === light.id).color = e.target.value; return m; })} />}
              </label>
              <button className="btn small" onClick={() => { change((m) => { m.lights = m.lights.filter((l) => l.id !== light.id); return m; }); setPicked(null); }}>Delete light</button>
            </div>
          )}
          {!hotspot && !token && !wall && !light && (
            <>
              <h3>{map.name}</h3>
              <p className="muted">{map.hotspots.length} hot spots, {map.tokens.length} tokens, {walls.length} walls, {lights.length} lights. Click one to edit it.</p>
              {walls.length > 0 && <button className="btn small" onClick={() => confirm(`Delete all ${walls.length} walls?`) && change((m) => { m.walls = []; return m; })}>Delete all walls</button>}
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

function TableEditor({ table, change, onDelete }) {
  // The results are edited as lines ("1-2: text"); the text is kept as typed until it is left.
  const [lines, setLines] = useState(() => resultsToText(table.results));
  const results = textToResults(lines);
  const skipped = lines.split(/\r?\n/).filter((l) => l.trim()).length - results.length;
  return (
    <div className="editor" style={{ gridTemplateColumns: '1fr 1fr' }}>
      <div className="form">
        <input value={table.name} onChange={(e) => change((t) => ({ ...t, name: e.target.value }))} style={{ fontSize: 16 }} />
        <label className="field"><span className="label">Roll</span><input value={table.formula} placeholder="1d20" onChange={(e) => change((t) => ({ ...t, formula: e.target.value }))} /></label>
        <textarea className="code" style={{ minHeight: 360 }} value={lines} placeholder={'One result a line:\n1-2: A goblin patrol\n3: Rain\n4-6: Nothing'}
          onChange={(e) => { setLines(e.target.value); const r = textToResults(e.target.value); change((t) => ({ ...t, results: r })); }} />
        {skipped > 0 && <div className="muted">{skipped} line{skipped === 1 ? '' : 's'} without a range (such as "3:" or "1-2:") will be left out.</div>}
        <div><button className="btn small" onClick={onDelete}>Delete table</button></div>
      </div>
      <div className="card">
        <h2>{table.name}</h2>
        <p className="muted">The GM rolls {table.formula} on it at the table; the log shows the result.</p>
        <table className="results">
          <tbody>{results.map((r, i) => <tr key={i}><td className="mono">{r.lo === r.hi ? r.lo : `${r.lo}–${r.hi}`}</td><td>{r.text}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function PlaylistEditor({ playlist, audio, change, onDelete }) {
  const setSound = (i, patch) => change((p) => ({ ...p, sounds: p.sounds.map((x, j) => (j === i ? { ...x, ...patch } : x)) }));
  return (
    <div className="form" style={{ maxWidth: 720 }}>
      <input value={playlist.name} onChange={(e) => change((p) => ({ ...p, name: e.target.value }))} style={{ fontSize: 16 }} />
      <p className="muted" style={{ margin: 0 }}>Sounds are audio files from the Asset Library (MP3, Ogg or WAV). The GM plays them at the table for everyone.</p>
      {playlist.sounds.map((x, i) => (
        <div key={x.id} className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <input value={x.name} onChange={(e) => setSound(i, { name: e.target.value })} style={{ width: 180 }} />
          <select value={x.asset ?? ''} onChange={(e) => setSound(i, { asset: e.target.value ? Number(e.target.value) : null })}>
            <option value="">No file</option>
            {audio.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <label className="row" style={{ gap: 4 }}>Volume <input type="range" min="0" max="1" step="0.05" value={x.volume} onChange={(e) => setSound(i, { volume: Number(e.target.value) })} /></label>
          <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={x.repeat} onChange={(e) => setSound(i, { repeat: e.target.checked })} /> Repeat</label>
          {x.asset && <audio controls preload="none" src={`/api/assets/${x.asset}/file`} style={{ height: 28 }} />}
          <button className="btn small" onClick={() => change((p) => ({ ...p, sounds: p.sounds.filter((_, j) => j !== i) }))}>✕</button>
        </div>
      ))}
      <div className="row" style={{ gap: 8 }}>
        <button className="btn small" onClick={() => change((p) => ({ ...p, sounds: [...p.sounds, { id: newId(), name: `Sound ${p.sounds.length + 1}`, asset: audio[0]?.id ?? null, volume: 0.5, repeat: false }] }))}>+ Sound</button>
        <button className="btn small" onClick={onDelete}>Delete playlist</button>
      </div>
    </div>
  );
}
