import { useEffect, useRef, useState } from 'react';
import { api, get, post } from '../api.js';
import { CROAKER_CAVE } from '../samples.js';

/** Uploads one File or Blob into a folder. */
export const uploadAsset = (folder, file, name = file.name) =>
  api('POST', `/assets?folder=${folder}&name=${encodeURIComponent(name)}`, file, { raw: true, headers: { 'Content-Type': file.type || 'application/octet-stream' } });

const size = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

export default function AssetsArea({ session }) {
  const [tree, setTree] = useState(null);
  const [folderId, setFolderId] = useState(null);
  const [assets, setAssets] = useState([]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const file = useRef(null);
  const gm = session.user.gm;

  const loadTree = async () => {
    const t = await get('/library/tree');
    setTree(t);
    setFolderId((id) => (id && t.folders.some((f) => f.id === id) ? id : t.rootId ?? t.folders[0]?.id ?? null));
  };
  const loadAssets = async (id = folderId) => { if (id) setAssets((await get(`/library/assets?folder=${id}`)).assets); else setAssets([]); };
  useEffect(() => { loadTree().catch((e) => setError(e.message)); }, []);
  useEffect(() => { loadAssets().catch((e) => setError(e.message)); }, [folderId]);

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

  if (!tree) return <div className="content muted">{error ?? 'Loading…'}</div>;
  const folders = tree.folders;
  const current = folders.find((f) => f.id === folderId);
  const children = (parentId) => folders.filter((f) => f.parentId === parentId);
  const Branch = ({ parentId, depth }) => children(parentId).map((f) => (
    <div key={f.id}>
      <button className={f.id === folderId ? 'side-item active' : 'side-item'} style={{ paddingLeft: 14 + depth * 14 }} onClick={() => setFolderId(f.id)}>
        <span>{f.parentId == null && gm ? 'Library' : f.name}</span>
        {gm && f.players && <span className="muted" title="Open to Players">👥</span>}
      </button>
      <Branch parentId={f.id} depth={depth + 1} />
    </div>
  ));

  return (
    <div className="split">
      <aside className="sidebar">
        <h4>Folders</h4>
        {folders.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No folders are open to Players yet.</p>}
        <Branch parentId={null} depth={0} />
      </aside>
      <section className="content"
        onDragOver={(e) => { if (current) e.preventDefault(); }}
        onDrop={(e) => { e.preventDefault(); if (current && e.dataTransfer.files.length) upload(e.dataTransfer.files); }}>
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
            <div className="asset-grid">
              {assets.map((a) => <AssetCard key={a.id} a={a} gm={gm} folders={folders} act={act} />)}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function AssetCard({ a, gm, folders, act }) {
  return (
    <div className="card asset-card">
      <div className="asset-preview">
        {a.kind === 'image' && <img src={a.url} alt={a.name} loading="lazy" />}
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
