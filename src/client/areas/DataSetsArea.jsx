import { useEffect, useRef, useState } from 'react';
import { get, post, put, del } from '../api.js';
import { readPdfFields } from '../import-sources.js';
import EntryForm from '../components/EntryForm.jsx';
import { DerivedPanel, ProblemsPanel, RollPanel } from '../components/EntryPanels.jsx';

/** A name as entries are matched by: any case, no marks such as "[R]", single spaces. */
const nameKey = (n) => String(n ?? '').toLowerCase().replace(/\[[a-z]\]/g, '').replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

export default function DataSetsArea({ ruleSet: rs, session }) {
  const kinds = Object.keys(rs?.kinds ?? {});
  const [kind, setKind] = useState(kinds[0]);
  const [entries, setEntries] = useState([]);
  const [counts, setCounts] = useState({});
  const [editing, setEditing] = useState(null); // {id, version, value, owner}
  const [error, setError] = useState(null);
  const [imported, setImported] = useState(null); // {file, problems} for the entry being edited, from a sheet import
  const [busy, setBusy] = useState(false);
  const [catalogs, setCatalogs] = useState([]); // bundled with the Rule Set, GMs only
  const [loading, setLoading] = useState(null); // the catalog being added
  const [catalogNote, setCatalogNote] = useState(null);
  const fileInput = useRef(null);
  const k = kinds.includes(kind) ? kind : kinds[0];
  const base = rs ? `/datasets/${encodeURIComponent(rs.id)}` : '';
  const gm = session.user.gm;
  const canWrite = gm || !!rs?.kinds[k]?.players;

  const refresh = async () => {
    const [list, c, cat] = await Promise.all([get(`${base}/${k}`), get(base), gm ? get(`${base}/catalogs`) : { catalogs: [] }]);
    setEntries(list.entries);
    setCounts(c.counts);
    setCatalogs(cat.catalogs);
  };
  const kindsText = (n) => Object.entries(n).map(([id, x]) => `${x} ${(x === 1 ? rs.kinds[id]?.label : rs.kinds[id]?.plural ?? id).toLowerCase()}`).join(' and ');
  const addCatalog = async (c) => {
    setError(null); setCatalogNote(null); setLoading(c.id);
    try {
      const r = await post(`${base}/catalogs/${encodeURIComponent(c.id)}`, {});
      const added = kindsText(r.added);
      setCatalogNote(`${c.name}: ${added ? `added ${added}` : 'nothing new to add'}${Object.keys(r.kept).length ? `; kept the ${kindsText(r.kept)} already here` : ''}.`);
      await refresh();
    } catch (e) { setError(e.message); } finally { setLoading(null); }
  };
  useEffect(() => { if (rs) { setEditing(null); setImported(null); setError(null); refresh().catch((e) => setError(e.message)); } }, [rs?.id, k]);

  // Sheet import: the Rule Set's imports.pdfForm rules turn a filled-in PDF form into an entry, which opens here
  // unsaved so it can be checked first. Names of other entries (weapons, spells) are matched in this Data Set.
  const sheetRules = rs?.compiled.imports?.pdfForm ?? [];
  const sheetKinds = new Set(sheetRules.map((r) => r.kind));
  const importSheet = async (file) => {
    setError(null); setBusy(true);
    try {
      const fields = await readPdfFields(await file.arrayBuffer());
      const lists = new Map();
      await Promise.all(kinds.map(async (id) => {
        const { entries: es } = await get(`${base}/${id}`);
        lists.set(id, new Map(es.map((e) => [nameKey(e.title), e.id])));
      }));
      const r = rs.importDoc('pdfForm', 'Sheet', fields, { entryNamed: (kindId, name) => lists.get(kindId)?.get(nameKey(name)) ?? null });
      if (!r || r.kind !== k) {
        const labels = sheetRules.map((x) => x.label ?? rs.kinds[x.kind].label).join(', ');
        throw new Error(`${file.name} is not a sheet the ${rs.name} Rule Set can import (it imports: ${labels}).`);
      }
      setEditing({ id: null, version: null, value: r.value });
      setImported({ file: file.name, problems: r.problems });
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };
  if (!rs) return <div className="content">No Rule Set is loaded.</div>;

  const open = async (id) => {
    setError(null);
    try {
      const e = await get(`${base}/entry/${id}`);
      setEditing({ id: e.id, version: e.version, owner: e.owner, value: rs.clean(k, e.data).value });
      setImported(null);
    } catch (err) { setError(err.message); }
  };
  const v = editing ? rs.validate(k, editing.value) : null;
  const save = async () => {
    setError(null);
    try {
      const e = editing.id
        ? await put(`${base}/entry/${editing.id}`, { data: v.value, version: editing.version })
        : await post(`${base}/${k}`, { data: v.value });
      setEditing({ id: e.id, version: e.version, owner: e.owner, value: rs.clean(k, e.data).value });
      setImported(null);
      await refresh();
    } catch (err) { setError(err.message); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${rs.titleOf(k, editing.value)}?`)) return;
    try { await del(`${base}/entry/${editing.id}`); setEditing(null); await refresh(); } catch (err) { setError(err.message); }
  };

  return (
    <div className="split-3">
      <aside className="sidebar">
        <h4>{rs.name}</h4>
        {kinds.map((id) => (
          <button key={id} className={id === k ? 'side-item active' : 'side-item'} onClick={() => setKind(id)}>
            <span>{rs.kinds[id].plural ?? rs.kinds[id].label}</span><span className="muted">{counts[id] ?? 0}</span>
          </button>
        ))}
        {gm && catalogs.length > 0 && (
          <div className="catalogs">
            <h4>Catalogs</h4>
            {catalogs.map((c) => {
              const total = Object.values(c.counts).reduce((a, b) => a + b, 0);
              const have = Object.values(c.present).reduce((a, b) => a + b, 0);
              return (
                <div key={c.id} className="catalog" title={`${c.description}

${c.license}`}>
                  <div><b>{c.name}</b></div>
                  <div className="muted">{kindsText(c.counts)}{have > 0 ? `; ${have === total ? 'all' : have} here` : ''}</div>
                  {have < total && (
                    <button className="btn" disabled={!!loading} onClick={() => addCatalog(c)}>
                      {loading === c.id ? 'Adding…' : have ? `Add the missing ${total - have}` : 'Add to the Data Set'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <p className="muted" style={{ fontSize: 12, padding: '10px 14px' }}>
          One shared Data Set per server. {gm ? 'As a GM you see and change every entry.' : 'You see and change your own characters.'}
        </p>
      </aside>
      <aside className="sidebar">
        <div style={{ padding: '0 14px 8px', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {canWrite && <button className="btn primary" onClick={() => { setImported(null); setEditing({ id: null, version: null, value: rs.defaults(k) }); }}>New {rs.kinds[k].label}</button>}
          {canWrite && sheetKinds.has(k) && (
            <>
              <button className="btn" disabled={busy} title={`From a PDF: ${sheetRules.filter((r) => r.kind === k).map((r) => r.label ?? r.kind).join(', ')}`}
                onClick={() => fileInput.current?.click()}>{busy ? 'Reading…' : 'Import sheet…'}</button>
              <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importSheet(f); }} />
            </>
          )}
          {gm && catalogs.filter((c) => c.counts[k] && (c.present[k] ?? 0) < c.counts[k]).map((c) => (
            <button key={c.id} className="btn" disabled={!!loading} title={`${c.description}

${c.license}`} onClick={() => addCatalog(c)}>
              {loading === c.id ? 'Importing…' : `Import ${c.name}${c.present[k] ? ` (${c.counts[k] - c.present[k]} missing)` : ''}`}
            </button>
          ))}
        </div>
        {gm && catalogNote && <p className="muted" style={{ padding: '0 14px' }}>{catalogNote}</p>}
        {entries.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No {(rs.kinds[k].plural ?? k).toLowerCase()} yet.</p>}
        {entries.map((e) => (
          <button key={e.id} className={editing?.id === e.id ? 'side-item active' : 'side-item'} onClick={() => open(e.id)}>
            <span>{e.title}</span>{gm && e.owner && e.owner !== session.user.name && <span className="muted">{e.owner}</span>}
          </button>
        ))}
      </aside>
      <section className="content">
        {error && <div className="card bad">{error}</div>}
        {editing && !editing.id && imported && (
          <div className="card">
            Read from <b>{imported.file}</b>. Check it, then Save; nothing is stored until you do. The PDF stayed in this browser.
            {imported.problems.length > 0 && <ul style={{ margin: '8px 0 0' }}>{imported.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>}
          </div>
        )}
        {!editing && <p className="muted">Pick an entry{canWrite ? ' or make a new one' : ''}. Its form, values and checks all come from the {rs.name} Rule Set, and the server checks it again on save.</p>}
        {editing && (
          <div className="editor">
            <div>
              <div className="row" style={{ marginBottom: 12 }}>
                <h2 className="grow" style={{ margin: 0 }}>{rs.titleOf(k, editing.value)}</h2>
                {editing.id && canWrite && <button className="btn" onClick={remove}>Delete</button>}
                {canWrite && <button className="btn primary" disabled={!v.ok} onClick={save}>Save</button>}
              </div>
              <EntryForm ruleSet={rs} kind={k} value={editing.value} onChange={(value) => setEditing({ ...editing, value })} errors={v.errors} />
            </div>
            <div className="side-panel">
              <ProblemsPanel errors={v.errors} />
              <RollPanel key={`${k}-${editing.id}`} ruleSet={rs} kind={k} value={v.value} />
              <DerivedPanel ruleSet={rs} kind={k} value={v.value} />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
