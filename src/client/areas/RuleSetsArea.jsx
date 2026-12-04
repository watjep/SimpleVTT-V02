import { useRef, useState } from 'react';
import { addRuleSet, removeRuleSet } from '../rulesets.js';
import { display } from '../../rules/script.js';
import EntryForm from '../components/EntryForm.jsx';
import { DerivedPanel, ProblemsPanel, RollPanel } from '../components/EntryPanels.jsx';

const TABS = ['Overview', 'Kinds', 'Enums', 'Tables', 'Functions', 'Rolls', 'Script console'];

export default function RuleSetsArea({ ruleSet: activeRuleSet, ruleSets, session, onRuleSetsChanged, onPickRuleSet }) {
  const [shownId, setShownId] = useState(activeRuleSet?.id);
  const [tab, setTab] = useState('Overview');
  const [loadProblems, setLoadProblems] = useState(null);
  const file = useRef(null);
  const shown = ruleSets.find((r) => (r.ruleSet?.id ?? r.json.id) === shownId) ?? ruleSets[0];
  const rs = shown?.ruleSet;

  const onFile = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const r = await addRuleSet(await f.text());
    setLoadProblems(r.ok ? null : { name: f.name, problems: r.problems });
    if (r.ok) onRuleSetsChanged();
  };

  return (
    <div className="split">
      <aside className="sidebar">
        <h4>Rule Sets</h4>
        {ruleSets.map((r) => {
          const id = r.ruleSet?.id ?? r.json.id;
          return (
            <button key={id} className={id === (rs?.id ?? shown?.json.id) ? 'side-item active' : 'side-item'} onClick={() => setShownId(id)}>
              <span>{r.ruleSet?.name ?? r.json.name ?? id}</span>
              <span className="muted">{r.problems ? '⚠' : r.bundled ? 'built in' : r.json.version}</span>
            </button>
          );
        })}
        <div style={{ padding: '10px 14px' }}>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={onFile} />
          {session.user?.gm
            ? <button className="btn" onClick={() => file.current.click()}>Add a Rule Set file…</button>
            : <p className="muted" style={{ fontSize: 12 }}>GMs can add Rule Set files to the server.</p>}
          <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>A Rule Set is one JSON file. It is checked as it loads; nothing is code.</p>
        </div>
      </aside>
      <section className="content">
        {loadProblems && (
          <div className="card">
            <h3 className="bad">{loadProblems.name} did not load</h3>
            <ul className="problems">{loadProblems.problems.map((p, i) => <li key={i}>{p}</li>)}</ul>
            <button className="btn small" onClick={() => setLoadProblems(null)}>Close</button>
          </div>
        )}
        {shown?.problems && (
          <div className="card"><h3 className="bad">{shown.json.name} no longer loads</h3>
            <ul className="problems">{shown.problems.map((p, i) => <li key={i}>{p}</li>)}</ul></div>
        )}
        {rs && (
          <>
            <div className="row" style={{ marginBottom: 6 }}>
              <h2 className="grow" style={{ margin: 0 }}>{rs.name} <span className="muted" style={{ fontSize: 13 }}>{rs.id} · v{rs.version}</span></h2>
              {activeRuleSet?.id !== rs.id && <button className="btn" onClick={() => onPickRuleSet(rs.id)}>Use this Rule Set</button>}
              {!shown.bundled && session.user?.gm && <button className="btn" onClick={async () => { await removeRuleSet(rs.id); onRuleSetsChanged(); setShownId(null); }}>Remove</button>}
            </div>
            <div className="tabs">{TABS.map((t) => <button key={t} className={t === tab ? 'tab active' : 'tab'} onClick={() => setTab(t)}>{t}</button>)}</div>
            {tab === 'Overview' && <Overview rs={rs} />}
            {tab === 'Kinds' && <Kinds rs={rs} />}
            {tab === 'Enums' && <Enums rs={rs} />}
            {tab === 'Tables' && <Tables rs={rs} />}
            {tab === 'Functions' && <Functions rs={rs} />}
            {tab === 'Rolls' && <Rolls rs={rs} />}
            {tab === 'Script console' && <Console rs={rs} />}
          </>
        )}
      </section>
    </div>
  );
}

function Overview({ rs }) {
  const count = (o) => Object.keys(o ?? {}).length;
  return (
    <>
      {rs.json.description && <p>{rs.json.description}</p>}
      <div className="card">
        <div className="row">
          {[['Kinds', rs.kinds], ['Enums', rs.enums], ['Tables', rs.tables], ['Functions', rs.functions], ['Rolls', rs.rolls]].map(([l, o]) => (
            <span key={l} className="pill">{count(o)} {l.toLowerCase()}</span>
          ))}
        </div>
        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>
          Kinds: {Object.values(rs.kinds).map((k) => k.plural ?? k.label).join(', ')}
        </p>
      </div>
      {rs.license && (
        <div className="card">
          <h4>License and attribution</h4>
          <p>{rs.license.attribution}</p>
          <p className="muted" style={{ margin: 0 }}>
            License: <a href={rs.license.url} target="_blank" rel="noreferrer">{rs.license.name}</a>
            {rs.license.source && <> · Source: <a href={rs.license.source} target="_blank" rel="noreferrer">{rs.license.source}</a></>}
          </p>
        </div>
      )}
    </>
  );
}

function specText(rs, spec) {
  const s = rs.resolve(spec);
  const named = spec.type !== s.type ? `${spec.type} → ` : '';
  const range = s.min != null || s.max != null ? ` ${s.min ?? ''}..${s.max ?? ''}` : '';
  switch (s.type) {
    case 'enum': return `${named}enum ${s.enum ?? '(own values)'}${s.optional ? ', optional' : ''}`;
    case 'record': return `${named}record by ${s.keys} of ${specText(rs, s.of)}`;
    case 'list': return `${named}list of ${specText(rs, s.of)}`;
    case 'object': return `${named}object {${Object.keys(s.fields).join(', ')}}`;
    case 'ref': return `ref to ${s.kind ?? 'any kind'}`;
    default: return `${named}${s.type}${range}${s.long ? ', long' : ''}${s.optional ? ', optional' : ''}`;
  }
}

function Kinds({ rs }) {
  const ids = Object.keys(rs.kinds);
  const [kind, setKind] = useState(ids[0]);
  const [view, setView] = useState('Try it');
  const [value, setValue] = useState(() => rs.defaults(ids[0]));
  const k = rs.kinds[kind];
  const pick = (id) => { setKind(id); setValue(rs.defaults(id)); };
  const v = rs.validate(kind, value);
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        <select value={kind} onChange={(e) => pick(e.target.value)}>{ids.map((id) => <option key={id} value={id}>{rs.kinds[id].label ?? id}</option>)}</select>
        {['Try it', 'Fields', 'Derived', 'Checks'].map((x) => <button key={x} className={x === view ? 'btn primary small' : 'btn small'} onClick={() => setView(x)}>{x}</button>)}
      </div>
      {view === 'Fields' && (
        <table className="grid"><thead><tr><th>Field</th><th>Label</th><th>Type</th><th>Default</th></tr></thead><tbody>
          {Object.entries(k.fields).map(([f, spec]) => (
            <tr key={f}><td><code>{f}</code></td><td>{rs.resolve(spec).label}</td><td className="muted">{specText(rs, spec)}</td><td><code>{display(rs.defaultOf(spec)).slice(0, 60)}</code></td></tr>
          ))}
        </tbody></table>
      )}
      {view === 'Derived' && (
        <table className="grid"><thead><tr><th>Name</th><th>Label</th><th>Formula</th></tr></thead><tbody>
          {Object.entries(k.derived ?? {}).map(([n, d]) => <tr key={n}><td><code>{n}</code></td><td>{d.label}</td><td><code>{d.formula}</code></td></tr>)}
        </tbody></table>
      )}
      {view === 'Checks' && (
        <table className="grid"><thead><tr><th>When</th><th>Must hold</th><th>Message</th></tr></thead><tbody>
          {(k.checks ?? []).map((c, i) => <tr key={i}><td><code>{c.when ?? 'always'}</code></td><td><code>{c.require}</code></td><td>{c.message}</td></tr>)}
        </tbody></table>
      )}
      {view === 'Try it' && (
        <div className="editor">
          <div>
            <p className="muted">A form made from the {k.label} fields. Change values to see the formulas and checks react. Nothing here is saved; the Data Sets area keeps entries.</p>
            <EntryForm ruleSet={rs} kind={kind} value={value} onChange={setValue} errors={v.errors} />
          </div>
          <div className="side-panel">
            <ProblemsPanel errors={v.errors} />
            <RollPanel key={kind} ruleSet={rs} kind={kind} value={v.value} />
            <DerivedPanel ruleSet={rs} kind={kind} value={v.value} />
          </div>
        </div>
      )}
    </>
  );
}

function Enums({ rs }) {
  return Object.entries(rs.enums).map(([id, e]) => (
    <div className="card" key={id}>
      <h3>{e.label ?? id} <span className="muted mono">{id}</span></h3>
      <div>{e.values.map((v) => (
        <span className="pill" key={v.id} title={Object.entries(v).filter(([k]) => !['id', 'name'].includes(k)).map(([k, x]) => `${k}: ${x}`).join('\n')}>
          {v.name ?? v.id}{v.name && v.name !== v.id ? <span className="muted mono"> {v.id}</span> : null}
        </span>
      ))}</div>
    </div>
  ));
}

function Tables({ rs }) {
  return Object.entries(rs.tables).map(([id, t]) => (
    <div className="card" key={id}>
      <h3><span className="mono">tables.{id}</span></h3>
      {t.label && <p className="muted">{t.label}</p>}
      {Array.isArray(t.data) && Array.isArray(t.data[0]) ? (
        <table className="grid"><tbody>
          {t.data.map((row, i) => <tr key={i}><th>{i + 1}</th>{row.map((x, j) => <td key={j}>{display(x)}</td>)}</tr>)}
        </tbody></table>
      ) : <code>{display(t.data)}</code>}
    </div>
  ));
}

function Functions({ rs }) {
  return (
    <table className="grid"><thead><tr><th>Function</th><th>What it does</th><th>Body</th></tr></thead><tbody>
      {Object.entries(rs.functions).map(([n, f]) => (
        <tr key={n}><td><code>{n}({(f.params ?? []).join(', ')})</code></td><td>{f.description}</td><td><code>{f.body}</code></td></tr>
      ))}
    </tbody></table>
  );
}

function Rolls({ rs }) {
  return (
    <table className="grid"><thead><tr><th>Roll</th><th>Made by</th><th>Choices</th><th>Formula</th></tr></thead><tbody>
      {Object.entries(rs.rolls).map(([id, r]) => (
        <tr key={id}><td>{r.label} <span className="muted mono">{id}</span></td><td>{(r.kinds ?? []).join(', ') || '—'}</td>
          <td>{Object.keys(r.params ?? {}).join(', ') || '—'}</td><td><code>{r.formula}</code></td></tr>
      ))}
    </tbody></table>
  );
}

const EXAMPLES = [
  'mod(15)',
  'pbForLevel(9)',
  'map(seq(1, 20), l => pbForLevel(l))',
  "enums.cr['1/4']",
  'average(2d20kh1)',
  'roll(2d6 + 3)',
  "let level = 7; tables.spellSlots[level - 1]",
  "armorClass({worn: 'medium', base: 14, shield: true, magicBonus: 1, unarmored: 'none'}, {dex: 3})",
];

function Console({ rs }) {
  const [src, setSrc] = useState(EXAMPLES[0]);
  const [kind, setKind] = useState('');
  let out, bad = false;
  try { out = display(rs.evaluate(src, kind ? { kind } : {})); } catch (e) { out = e.message; bad = true; }
  return (
    <div style={{ maxWidth: 900 }}>
      <p className="muted">Every formula, check and roll in a Rule Set is written in VTT Script. Try it here against this Rule Set's functions, enums and tables. Pick a kind to also see a new entry's fields and derived values by name.</p>
      <div className="row" style={{ marginBottom: 8 }}>
        <span className="muted">Entry scope</span>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">None</option>
          {Object.entries(rs.kinds).map(([id, k]) => <option key={id} value={id}>A new {k.label}</option>)}
        </select>
      </div>
      <textarea className="code" rows={4} value={src} onChange={(e) => setSrc(e.target.value)} spellCheck={false} />
      <div className={bad ? 'console-out bad mono' : 'console-out mono'}>{out}</div>
      <h4 style={{ marginTop: 16 }}>Examples</h4>
      <div>{EXAMPLES.map((x) => <button key={x} className="btn small" style={{ margin: '0 6px 6px 0' }} onClick={() => setSrc(x)}><code>{x}</code></button>)}</div>
    </div>
  );
}
