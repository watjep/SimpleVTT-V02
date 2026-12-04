import { useEffect, useRef, useState } from 'react';
import { api, get, post } from '../api.js';
import { CROAKER_CAVE } from '../samples.js';

/** Uploads one File or Blob into a folder. */
export const uploadAsset = (folder, file, name = file.name) =>
  api('POST', `/assets?folder=${folder}&name=${encodeURIComponent(name)}`, file, { raw: true, headers: { 'Content-Type': file.type || 'application/octet-stream' } });

const DRAG_TYPE = 'application/x-simplevtt-assets';
const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

export default function AssetsArea({ session }) {
  const [tree, setTree] = useState(null);
  const [folderId, setFolderId] = useState(null);
  const [assets, setAssets] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  // Selected asset ids, and the card a Shift-click range starts from.
  const [selected, setSelected] = useState(() => new Set());
  const [anchor, setAnchor] = useState(null);
  const [dropOn, setDropOn] = useState(null);
  // A drag rectangle on empty space: {x0, y0, x1, y1} in window coordinates while the mouse is down.
  const [marquee, setMarquee] = useState(null);
  const justBoxed = useRef(false);
  const file = useRef(null);
  const gm = session.user.gm;

  const loadTree = async () => {
    const t = await get('/library/tree');
    setTree(t);
    setFolderId((id) => (id && t.folders.some((f) => f.id === id) ? id : t.rootId ?? t.folders[0]?.id ?? null));
  };
  const loadAssets = async (id = folderId) => { if (id) setAssets((await get(`/library/assets?folder=${id}`)).assets); else setAssets([]); };
  useEffect(() => { loadTree().catch((e) => setError(e.message)); }, []);
  useEffect(() => { setSelected(new Set()); setAnchor(null); loadAssets().catch((e) => setError(e.message)); }, [folderId]);
  // Keep only selected ids that are still in this folder.
  useEffect(() => { setSelected((sel) => new Set(assets.filter((a) => sel.has(a.id)).map((a) => a.id))); }, [assets]);

  const act = async (fn) => {
    setError(null);
    try { await fn(); await loadTree(); await loadAssets(); } catch (e) { setError(e.message); }
  };
  const upload = (files) => act(async () => {
    for (const [i, f] of [...files].entries()) {
      setBusy(`Uploading ${i + 1} of ${files.length}: ${f.name}`);
      try { await uploadAsset(folderId, f); } finally { setBusy(null); }
    }
  });
  const addSamples = () => act(async () => {
    setBusy('Adding the Croaker Cave maps…');
    try {
      for (const [label, url] of [['Croaker Cave (Player).png', CROAKER_CAVE.player], ['Croaker Cave (GM).png', CROAKER_CAVE.gm]]) {
        await uploadAsset(folderId, await (await fetch(url)).blob(), label);
      }
    } finally { setBusy(null); }
  });

  /** Click selects one card; Ctrl (or Cmd) adds or removes one; Shift selects the range from the last click. */
  const pick = (e, a) => {
    const i = assets.findIndex((x) => x.id === a.id);
    if (e.shiftKey && anchor != null) {
      const j = Math.max(0, assets.findIndex((x) => x.id === anchor));
      const range = assets.slice(Math.min(i, j), Math.max(i, j) + 1).map((x) => x.id);
      setSelected((sel) => new Set([...(e.ctrlKey || e.metaKey ? sel : []), ...range]));
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSelected((sel) => { const n = new Set(sel); if (n.has(a.id)) n.delete(a.id); else n.add(a.id); return n; });
    } else setSelected(new Set([a.id]));
    setAnchor(a.id);
  };
  const removeSelected = () => {
    const doomed = assets.filter((a) => selected.has(a.id) && a.canDelete);
    if (!doomed.length) return;
    const skipped = selected.size - doomed.length;
    const what = doomed.length === 1 ? doomed[0].name : `these ${doomed.length} files`;
    if (!confirm(`Delete ${what}? This cannot be undone.${skipped ? ` (${skipped} you can't delete will stay.)` : ''}`)) return;
    act(async () => { for (const a of doomed) await post('/assets/delete', { id: a.id }); });
  };
  const moveTo = (ids, folder) => act(async () => {
    for (const id of ids) await post('/assets/move', { id, folder });
    setSelected(new Set());
  });
  // Delete (or Backspace on a Mac keyboard) deletes the selection; Escape clears it; Ctrl+A selects every card.
  const keys = useRef(null);
  keys.current = (e) => {
    if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (e.key === 'Delete' || (e.key === 'Backspace' && e.metaKey)) { if (selected.size) { e.preventDefault(); removeSelected(); } }
    else if (e.key === 'Escape') setSelected(new Set());
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && assets.length) { e.preventDefault(); setSelected(new Set(assets.map((a) => a.id))); }
  };
  useEffect(() => {
    const h = (e) => keys.current(e);
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  if (!tree) return <div className="content muted">{error ?? 'Loading…'}</div>;
  const folders = tree.folders;
  const current = folders.find((f) => f.id === folderId);
  const children = (parentId) => folders.filter((f) => f.parentId === parentId);
  const dragged = (e) => [...e.dataTransfer.types].includes(DRAG_TYPE);
  // Folders take dragged cards: they move there.
  const branch = (parentId, depth) => children(parentId).map((f) => (
    <div key={f.id}>
      <button className={`side-item${f.id === folderId ? ' active' : ''}${dropOn === f.id ? ' drop-target' : ''}`} style={{ paddingLeft: 14 + depth * 14 }}
        onClick={() => setFolderId(f.id)}
        onDragOver={(e) => { if (gm && dragged(e) && f.id !== folderId) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDropOn(f.id); } }}
        onDragLeave={() => setDropOn((d) => (d === f.id ? null : d))}
        onDrop={(e) => {
          setDropOn(null);
          if (!dragged(e)) return;
          e.preventDefault();
          moveTo(JSON.parse(e.dataTransfer.getData(DRAG_TYPE)), f.id);
        }}>
        <span>{f.parentId == null && gm ? 'Library' : f.name}</span>
        {gm && f.players && <span className="muted" title="Open to Players">👥</span>}
      </button>
      {branch(f.id, depth + 1)}
    </div>
  ));
  const startDrag = (e, a) => {
    const ids = selected.has(a.id) ? assets.filter((x) => selected.has(x.id)).map((x) => x.id) : [a.id];
    if (!selected.has(a.id)) { setSelected(new Set([a.id])); setAnchor(a.id); }
    e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
    e.dataTransfer.effectAllowed = 'move';
    if (ids.length > 1) {
      const tag = document.createElement('div');
      tag.className = 'drag-count';
      tag.textContent = `${ids.length} files`;
      document.body.appendChild(tag);
      e.dataTransfer.setDragImage(tag, 10, 10);
      setTimeout(() => tag.remove());
    }
  };
  /** Mouse down on empty space starts a drag rectangle; Ctrl or Shift keeps what was selected and adds to it. */
  const startBox = (e) => {
    if (e.button !== 0 || e.target.closest('.asset-card, button, select, input, label, a, audio, .card')) return;
    const section = e.currentTarget;
    const base = e.ctrlKey || e.metaKey || e.shiftKey ? new Set(selected) : new Set();
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false;
    e.preventDefault();
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      const box = { x0, y0, x1: ev.clientX, y1: ev.clientY };
      setMarquee(box);
      const l = Math.min(box.x0, box.x1), r = Math.max(box.x0, box.x1), t = Math.min(box.y0, box.y1), b = Math.max(box.y0, box.y1);
      const hit = new Set(base);
      for (const el of section.querySelectorAll('.asset-card[data-id]')) {
        const c = el.getBoundingClientRect();
        if (c.right >= l && c.left <= r && c.bottom >= t && c.top <= b) hit.add(Number(el.dataset.id));
      }
      setSelected(hit);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      setMarquee(null);
      // The click that may follow this mouse up must not clear the new selection; no click comes when the
      // mouse goes up over another element, so the flag only lasts until the click would have arrived.
      justBoxed.current = moved;
      setTimeout(() => { justBoxed.current = false; });
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const nSel = selected.size;
  const nDeletable = assets.filter((a) => selected.has(a.id) && a.canDelete).length;

  return (
    <div className="split">
      <aside className="sidebar">
        <h4>Folders</h4>
        {folders.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No folders are open to Players yet.</p>}
        {branch(null, 0)}
      </aside>
      <section className="content"
        onMouseDown={startBox}
        onClick={(e) => {
          if (justBoxed.current) { justBoxed.current = false; return; }
          if (!e.target.closest('.asset-card, button, select, input, label')) setSelected(new Set());
        }}
        onDragOver={(e) => { if (current && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); }}
        onDrop={(e) => { if (!current || !e.dataTransfer.files.length) return; e.preventDefault(); upload(e.dataTransfer.files); }}>
        {current && (
          <>
            <div className="row" style={{ marginBottom: 12 }}>
              <h2 className="grow" style={{ margin: 0 }}>{current.parentId == null ? 'Library' : current.name}</h2>
              <input ref={file} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
              <button className="btn primary" disabled={!!busy} onClick={() => file.current.click()}>Upload…</button>
              {gm && <button className="btn" onClick={() => { const n = prompt('New folder name'); if (n) act(() => post('/library/folders', { parent: current.id, name: n })); }}>New folder</button>}
              {gm && current.parentId != null && (
                <>
                  <label className="row" style={{ gap: 4 }} title="Players can see and add files here">
                    <input type="checkbox" checked={current.players} onChange={(e) => act(() => post('/library/folders/players', { id: current.id, players: e.target.checked }))} /> Open to Players
                  </label>
                  <button className="btn" onClick={() => { const n = prompt('Rename folder', current.name); if (n) act(() => post('/library/folders/rename', { id: current.id, name: n })); }}>Rename</button>
                  <button className="btn" onClick={() => act(() => post('/library/folders/delete', { id: current.id }))}>Delete folder</button>
                </>
              )}
            </div>
            {gm && current.open && current.parentId != null && !current.players && <p className="muted">Open to Players through a folder above it.</p>}
            {busy && <div className="card">{busy}</div>}
            {error && <div className="card bad">{error}</div>}
            {assets.length === 0 && (
              <div className="card muted">
                Nothing here yet. Upload files or drop them on this page: PNG, JPEG, WebP or GIF images, MP3, OGG or WAV sounds, TXT or MD text, PDFs and fonts.
                {gm && <div style={{ marginTop: 10 }}><button className="btn" onClick={addSamples}>Add the Croaker Cave sample maps here</button></div>}
              </div>
            )}
            {assets.length > 0 && (
              <div className="row muted" style={{ marginBottom: 8, minHeight: 30 }}>
                {nSel === 0
                  ? <span>Click or drag a box to select, Shift or Ctrl to select more.{gm ? ' Drag onto a folder to move.' : ''} Delete removes the selection.</span>
                  : (
                    <>
                      <span>{nSel} selected</span>
                      {nDeletable > 0 && <button className="btn small" onClick={removeSelected}>Delete{nDeletable > 1 ? ` ${nDeletable}` : ''}</button>}
                      <button className="btn small" onClick={() => setSelected(new Set())}>Clear</button>
                    </>
                  )}
              </div>
            )}
            {marquee && (
              <div className="marquee" style={{ left: Math.min(marquee.x0, marquee.x1), top: Math.min(marquee.y0, marquee.y1),
                width: Math.abs(marquee.x1 - marquee.x0), height: Math.abs(marquee.y1 - marquee.y0) }} />
            )}
            <div className="asset-grid">
              {assets.map((a) => (
                <AssetCard key={a.id} a={a} gm={gm} folders={folders} act={act} selected={selected.has(a.id)}
                  onPick={(e) => pick(e, a)} onDragStart={gm ? (e) => startDrag(e, a) : null} />
              ))}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function AssetCard({ a, gm, folders, act, selected, onPick, onDragStart }) {
  return (
    <div className={selected ? 'card asset-card selected' : 'card asset-card'} aria-selected={selected} data-id={a.id}
      draggable={!!onDragStart} onDragStart={onDragStart ?? undefined}
      onMouseDown={(e) => { if (e.shiftKey && !e.target.closest('button, select, audio, a')) e.preventDefault(); }}
      onClick={(e) => { if (!e.target.closest('button, select, audio, a')) onPick(e); }}>
      <div className="asset-preview">
        {a.kind === 'image' && <img src={a.url} alt={a.name} loading="lazy" draggable={false} />}
        {a.kind === 'audio' && <audio controls src={a.url} />}
        {a.kind !== 'image' && a.kind !== 'audio' && <a href={a.url} target="_blank" rel="noreferrer" className="asset-kind">{a.kind.toUpperCase()}</a>}
      </div>
      <div className="asset-name" title={a.name}>{a.name}</div>
      <div className="muted" style={{ fontSize: 12 }}>{a.width ? `${a.width}×${a.height} · ` : ''}{size(a.bytes)}{a.addedBy ? ` · ${a.addedBy}` : ''}</div>
      <div className="row" style={{ marginTop: 6, gap: 4 }}>
        {gm && <button className="btn small" onClick={() => { const n = prompt('Rename', a.name); if (n) act(() => post('/assets/rename', { id: a.id, name: n })); }}>Rename</button>}
        {gm && (
          <select className="small-select" value="" onChange={(e) => e.target.value && act(() => post('/assets/move', { id: a.id, folder: Number(e.target.value) }))}>
            <option value="">Move to…</option>
            {folders.filter((f) => f.id !== a.folderId).map((f) => <option key={f.id} value={f.id}>{f.parentId == null ? 'Library' : f.name}</option>)}
          </select>
        )}
        {a.canDelete && <button className="btn small" onClick={() => confirm(`Delete ${a.name}?`) && act(() => post('/assets/delete', { id: a.id }))}>Delete</button>}
      </div>
    </div>
  );
}
