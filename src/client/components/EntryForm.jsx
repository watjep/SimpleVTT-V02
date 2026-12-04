// A form built from a Rule Set kind's field specs. Nothing here knows about any game system.
import { parseDice } from '../../rules/script.js';

/** Errors keyed by path, for the fields to show under themselves. */
export function errorsByPath(errors) {
  const out = {};
  for (const e of errors) if (e.path) (out[e.path] ??= []).push(e.message);
  return out;
}

export default function EntryForm({ ruleSet, kind, value, onChange, errors = [] }) {
  const k = ruleSet.kind(kind);
  const errs = errorsByPath(errors);
  return (
    <div className="form">
      {Object.entries(k.fields).map(([name, spec]) => (
        <Field key={name} ruleSet={ruleSet} spec={spec} path={name} value={value[name]} errs={errs}
          onChange={(v) => onChange({ ...value, [name]: v })} />
      ))}
    </div>
  );
}

function Field({ ruleSet, spec, path, value, onChange, errs }) {
  const s = ruleSet.resolve(spec);
  const label = s.label ?? path.split('.').pop();
  const wide = (s.type === 'text' && s.long) || s.type === 'list' || s.type === 'object' || s.type === 'record';
  const mine = errs[path] ?? [];
  return (
    <div className={wide ? 'field long' : 'field'} data-path={path}>
      <div className="label">{label}{s.required && <span className="bad"> *</span>}</div>
      <div>
        <Input ruleSet={ruleSet} spec={s} path={path} value={value} onChange={onChange} errs={errs} invalid={mine.length > 0} />
        {s.help && <div className="muted" style={{ fontSize: 12 }}>{s.help}</div>}
        {mine.map((m, i) => <div key={i} className="error-text">{m}</div>)}
      </div>
    </div>
  );
}

function Input({ ruleSet, spec: s, path, value, onChange, errs, invalid }) {
  const cls = invalid ? 'invalid' : undefined;
  switch (s.type) {
    case 'text':
      return s.long
        ? <textarea className={cls} value={value ?? ''} maxLength={s.max} onChange={(e) => onChange(e.target.value)} />
        : <input className={cls} style={{ width: '100%' }} value={value ?? ''} maxLength={s.max} onChange={(e) => onChange(e.target.value)} />;
    case 'int': case 'number':
      return (
        <input className={cls} type="number" value={value ?? ''} min={s.min} max={s.max} step={s.type === 'int' ? 1 : 'any'}
          placeholder={s.optional ? '—' : undefined}
          onChange={(e) => onChange(e.target.value === '' ? (s.optional ? null : 0) : Number(e.target.value))} />
      );
    case 'bool':
      return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked)} />;
    case 'enum':
      return (
        <select className={cls} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
          {s.optional && <option value="">—</option>}
          {ruleSet.enumValues(s).map((v) => <option key={v.id} value={v.id}>{v.name ?? v.id}</option>)}
        </select>
      );
    case 'dice': {
      const bad = value && !parseDice(value);
      return <input className={bad || invalid ? 'invalid mono' : 'mono'} value={value ?? ''} placeholder="e.g. 1d8+2" onChange={(e) => onChange(e.target.value)} />;
    }
    case 'object':
      return (
        <div className="fieldset">
          {Object.entries(s.fields).map(([f, spec]) => (
            <Field key={f} ruleSet={ruleSet} spec={spec} path={`${path}.${f}`} value={value?.[f]} errs={errs}
              onChange={(v) => onChange({ ...value, [f]: v })} />
          ))}
        </div>
      );
    case 'record': {
      const of = ruleSet.resolve(s.of);
      return (
        <div className="record">
          {ruleSet.enums[s.keys].values.map((e) => (
            <label key={e.id} title={e.name}>
              <span>{e.abbr ?? e.name ?? e.id}</span>
              <Input ruleSet={ruleSet} spec={of} path={`${path}.${e.id}`} value={value?.[e.id]} errs={errs}
                invalid={!!errs[`${path}.${e.id}`]} onChange={(v) => onChange({ ...value, [e.id]: v })} />
            </label>
          ))}
        </div>
      );
    }
    case 'list': {
      const of = ruleSet.resolve(s.of);
      const items = value ?? [];
      if (of.type === 'enum') {
        // A list of choices: one checkbox each.
        return (
          <div className="checks">
            {ruleSet.enumValues(of).map((v) => (
              <label key={v.id}>
                <input type="checkbox" checked={items.includes(v.id)}
                  onChange={(e) => onChange(e.target.checked ? ruleSet.enumValues(of).map((x) => x.id).filter((id) => id === v.id || items.includes(id)) : items.filter((x) => x !== v.id))} />
                {v.name ?? v.id}
              </label>
            ))}
          </div>
        );
      }
      return (
        <div className="fieldset">
          {items.length === 0 && <div className="muted">None yet.</div>}
          {items.map((item, i) => (
            <div className="list-row" key={i}>
              <Input ruleSet={ruleSet} spec={of} path={`${path}.${i}`} value={item} errs={errs} invalid={!!errs[`${path}.${i}`]}
                onChange={(v) => onChange(items.map((x, j) => (j === i ? v : x)))} />
              <button className="btn small" title="Remove" onClick={() => onChange(items.filter((_, j) => j !== i))}>✕</button>
            </div>
          ))}
          <div>
            <button className="btn small" disabled={s.max != null && items.length >= s.max}
              onClick={() => onChange([...items, ruleSet.defaultOf(s.of)])}>+ Add {(of.label ?? 'entry').toLowerCase()}</button>
          </div>
        </div>
      );
    }
    case 'ref': case 'asset':
      return <input className={cls} value={value ?? ''} placeholder={s.type === 'asset' ? 'Asset id (the Assets area comes next)' : `${s.kind ?? 'Entry'} id`}
        onChange={(e) => onChange(e.target.value || null)} />;
    default:
      return <span className="bad">Unknown field type {s.type}</span>;
  }
}
