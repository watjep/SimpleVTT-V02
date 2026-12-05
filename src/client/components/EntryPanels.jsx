// The panels beside an entry form: its derived values, its problems, and the rolls it can make.
import { useState } from 'react';
import { display, typeOf } from '../../rules/script.js';

/** A value as a sheet shows it; `format: "signed"` writes +2 / −1. */
export function formatValue(v, format) {
  if (format === 'signed' && typeof v === 'number') return v >= 0 ? `+${v}` : `−${-v}`;
  if (v === null || v === undefined) return '—';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return display(v);
}

export function DerivedPanel({ ruleSet, kind, value }) {
  const k = ruleSet.kind(kind);
  let result;
  try { result = ruleSet.derive(kind, value); } catch (e) { return <div className="card bad">{e.message}</div>; }
  const nameOf = (field, key) => {
    // Label record keys by the enum the matching field (or any enum) uses.
    for (const e of Object.values(ruleSet.enums)) { const hit = e.values.find((v) => v.id === key); if (hit) return hit.abbr ?? hit.name ?? key; }
    return key;
  };
  return (
    <div className="card derived">
      <h4>Worked out by the Rule Set</h4>
      <dl>
        {Object.entries(k.derived ?? {}).filter(([, d]) => !d.hidden).map(([name, d]) => {
          const v = result.values[name];
          return [
            <dt key={`${name}-t`} title={d.formula}>{d.label ?? name}</dt>,
            <dd key={`${name}-d`}>
              {name in result.errors ? <span className="bad">{result.errors[name]}</span>
                : typeOf(v) === 'record' && v !== null && Object.values(v).every((x) => typeof x === 'number')
                  ? <div className="mini">{Object.entries(v).map(([key, x]) => <span key={key}>{nameOf(name, key)} {formatValue(x, d.format)}</span>)}</div>
                  : formatValue(v, d.format)}
            </dd>,
          ];
        })}
      </dl>
    </div>
  );
}

export function ProblemsPanel({ errors }) {
  if (!errors.length) return <div className="card good">Ready to save: every field and check passes.</div>;
  return (
    <div className="card">
      <h4>Problems</h4>
      <ul className="problems">{errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
    </div>
  );
}

export function RollPanel({ ruleSet, kind, value }) {
  const rolls = ruleSet.rollsFor(kind);
  const [picked, setPicked] = useState(rolls[0]?.[0] ?? null);
  const [params, setParams] = useState({});
  const [log, setLog] = useState([]);
  if (!rolls.length) return null;
  const roll = ruleSet.rolls[picked] ?? rolls[0][1];
  const rollId = ruleSet.rolls[picked] ? picked : rolls[0][0];
  const p = params[rollId] ?? {};
  let dice = null, err = null;
  try { dice = ruleSet.rollDice(rollId, kind, value, p); } catch (e) { err = e.message; }
  const paramLabel = () => Object.entries(roll.params ?? {}).map(([n, spec]) => {
    const v = p[n] ?? ruleSet.defaultOf(spec);
    const s = ruleSet.resolve(spec);
    if (s.type === 'enum') { const hit = ruleSet.enumValues(s).find((x) => x.id === v); return hit?.name ?? v; }
    if (s.type === 'bool') return v ? s.label : null;
    return null;
  }).filter(Boolean).join(', ');
  const doRoll = () => {
    const r = dice.roll();
    setLog((l) => [{ label: `${roll.label}${paramLabel() ? ` (${paramLabel()})` : ''}`, ...r, at: Date.now() }, ...l].slice(0, 30));
  };
  return (
    <div className="card">
      <h4>Rolls</h4>
      <div className="row" style={{ marginBottom: 8 }}>
        <select value={rollId} onChange={(e) => setPicked(e.target.value)}>
          {rolls.map(([id, r]) => <option key={id} value={id}>{r.label ?? id}</option>)}
        </select>
        {Object.entries(roll.params ?? {}).map(([n, spec]) => {
          const s = ruleSet.resolve(spec);
          const v = p[n] ?? ruleSet.defaultOf(spec);
          const set = (x) => setParams({ ...params, [rollId]: { ...p, [n]: x } });
          if (s.type === 'enum') return (
            <select key={n} value={v} title={s.label} onChange={(e) => set(e.target.value)}>
              {ruleSet.enumValues(s).map((x) => <option key={x.id} value={x.id}>{x.name ?? x.id}</option>)}
            </select>
          );
          if (s.type === 'bool') return <label key={n} className="row" style={{ gap: 4 }}><input type="checkbox" checked={!!v} onChange={(e) => set(e.target.checked)} />{s.label}</label>;
          return null;
        })}
      </div>
      <div className="row" style={{ marginBottom: 8 }}>
        <code className="grow">{err ? <span className="bad">{err}</span> : String(dice)}</code>
        <button className="btn primary" disabled={!dice} onClick={doRoll}>Roll</button>
      </div>
      <div className="roll-log">
        {log.map((r) => (
          <div className="roll-entry" key={r.at}>
            <div className="row"><span className="grow">{r.label}</span><span className="roll-total">{r.total}</span></div>
            <div className="muted mono">
              {r.parts.map((pt, i) => (
                <span key={i}>{pt.neg ? (i > 0 ? ' − ' : '−') : i > 0 && ' + '}{pt.count}d{pt.sides} [{pt.rolls.map((x, j) => (
                  <span key={j} className={pt.kept.includes(j) ? '' : 'die-dropped'}>{j > 0 && ', '}{x}</span>))}]</span>
              ))}
              {r.mod ? ` ${r.mod > 0 ? '+' : '−'} ${Math.abs(r.mod)}` : ''}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
