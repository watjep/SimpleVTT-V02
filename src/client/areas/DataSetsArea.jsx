import { useEffect, useState } from 'react';
import { listEntries, saveEntry, deleteEntry, countEntries } from '../datasets.js';
import EntryForm from '../components/EntryForm.jsx';
import { DerivedPanel, ProblemsPanel, RollPanel } from '../components/EntryPanels.jsx';

export default function DataSetsArea({ ruleSet: rs }) {
  const kinds = Object.keys(rs?.kinds ?? {});
  const [kind, setKind] = useState(kinds[0]);
  const [entries, setEntries] = useState([]);
  const [editing, setEditing] = useState(null); // {id, value}
  const [counts, setCounts] = useState({});
  const k = kinds.includes(kind) ? kind : kinds[0];

  const refresh = () => { setEntries(listEntries(rs.id, k)); setCounts(countEntries(rs.id)); };
  useEffect(() => { if (rs) { refresh(); setEditing(null); } }, [rs?.id, k]);
  if (!rs) return <div className="content">No Rule Set is loaded.</div>;

  const v = editing ? rs.validate(k, editing.value) : null;
  const save = () => {
    const id = saveEntry(rs.id, k, editing.id, v.value);
    setEditing({ id, value: v.value });
    refresh();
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
          Entries are kept in this browser for now; they move to the server's shared Data Set when it is built.
        </p>
      </aside>
      <aside className="sidebar">
        <div style={{ padding: '0 14px 8px' }}>
          <button className="btn primary" onClick={() => setEditing({ id: null, value: rs.defaults(k) })}>New {rs.kinds[k].label}</button>
        </div>
        {entries.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No {(rs.kinds[k].plural ?? k).toLowerCase()} yet.</p>}
        {entries.map((e) => (
          <button key={e.id} className={editing?.id === e.id ? 'side-item active' : 'side-item'} onClick={() => setEditing({ id: e.id, value: rs.clean(k, e.data).value })}>
            <span>{rs.titleOf(k, e.data)}</span>
          </button>
        ))}
      </aside>
      <section className="content">
        {!editing && <p className="muted">Pick an entry or make a new one. Its form, values and checks all come from the {rs.name} Rule Set.</p>}
        {editing && (
          <div className="editor">
            <div>
              <div className="row" style={{ marginBottom: 12 }}>
                <h2 className="grow" style={{ margin: 0 }}>{rs.titleOf(k, editing.value)}</h2>
                {editing.id && <button className="btn" onClick={() => { deleteEntry(rs.id, k, editing.id); setEditing(null); refresh(); }}>Delete</button>}
                <button className="btn primary" disabled={!v.ok} onClick={save}>Save</button>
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
