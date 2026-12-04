import { useEffect, useState } from 'react';
import { get, post, put, del } from '../api.js';
import EntryForm from '../components/EntryForm.jsx';
import { DerivedPanel, ProblemsPanel, RollPanel } from '../components/EntryPanels.jsx';

export default function DataSetsArea({ ruleSet: rs, session }) {
  const kinds = Object.keys(rs?.kinds ?? {});
  const [kind, setKind] = useState(kinds[0]);
  const [entries, setEntries] = useState([]);
  const [counts, setCounts] = useState({});
  const [editing, setEditing] = useState(null); // {id, version, value, owner}
  const [error, setError] = useState(null);
  const k = kinds.includes(kind) ? kind : kinds[0];
  const base = rs ? `/datasets/${encodeURIComponent(rs.id)}` : '';
  const gm = session.user.gm;
  const canWrite = gm || !!rs?.kinds[k]?.players;

  const refresh = async () => {
    const [list, c] = await Promise.all([get(`${base}/${k}`), get(base)]);
    setEntries(list.entries);
    setCounts(c.counts);
  };
  useEffect(() => { if (rs) { setEditing(null); setError(null); refresh().catch((e) => setError(e.message)); } }, [rs?.id, k]);
  if (!rs) return <div className="content">No Rule Set is loaded.</div>;

  const open = async (id) => {
    setError(null);
    try {
      const e = await get(`${base}/entry/${id}`);
      setEditing({ id: e.id, version: e.version, owner: e.owner, value: rs.clean(k, e.data).value });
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
        <p className="muted" style={{ fontSize: 12, padding: '10px 14px' }}>
          One shared Data Set per server. {gm ? 'As a GM you see and change every entry.' : 'You see and change your own characters.'}
        </p>
      </aside>
      <aside className="sidebar">
        <div style={{ padding: '0 14px 8px' }}>
          {canWrite && <button className="btn primary" onClick={() => setEditing({ id: null, version: null, value: rs.defaults(k) })}>New {rs.kinds[k].label}</button>}
        </div>
        {entries.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No {(rs.kinds[k].plural ?? k).toLowerCase()} yet.</p>}
        {entries.map((e) => (
          <button key={e.id} className={editing?.id === e.id ? 'side-item active' : 'side-item'} onClick={() => open(e.id)}>
            <span>{e.title}</span>{gm && e.owner && e.owner !== session.user.name && <span className="muted">{e.owner}</span>}
          </button>
        ))}
      </aside>
      <section className="content">
        {error && <div className="card bad">{error}</div>}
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
