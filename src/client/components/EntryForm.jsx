// A form built from a Rule Set kind's field specs. Nothing here knows about any game system.
import { useEffect, useState } from 'react';
import { parseDice } from '../../rules/script.js';
import { get } from '../api.js';

// Pickers for ref fields (other Data Set entries) and asset fields (files in the Assets area). Lists are loaded
// once per page and shared by every picker.
const lists = new Map();
function useList(url) {
  const [items, setItems] = useState(lists.get(url)?.items ?? null);
  useEffect(() => {
    let p = lists.get(url);
    if (!p) { p = { promise: get(url).then((r) => (p.items = r.entries ?? r.assets ?? [])).catch(() => (p.items = [])) }; lists.set(url, p); }
    let live = true;
    p.promise.then((x) => live && setItems(x));
    return () => { live = false; };
  }, [url]);
  return items;
}
/** Call after entries or assets change so pickers load again. */
export const forgetPickerLists = () => lists.clear();

function Picker({ cls, url, value, onChange, label, none }) {
  const items = useList(url);
  const known = items?.some((x) => String(x.id) === String(value));
  return (
    <select className={cls} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{items == null ? 'Loading…' : none}</option>
      {value && items && !known && <option value={value}>(missing: {value})</option>}
      {items?.map((x) => <option key={x.id} value={String(x.id)}>{label(x)}</option>)}
    </select>
  );
}

/** Errors keyed by path, for the fields to show under themselves. */
export function errorsByPath(errors) {
  const out = {};
  for (const e of errors) if (e.path) (out[e.path] ??= []).push(e.message);
  return out;
}

/**
 * `derived` (the entry's worked-out values) lets fields with `shows` show them beside their parts, and
 * `optionsFor(field)` gives the choices of a field with `options` (a species' lineages). The kind's `layout` puts
 * fields in rows of columns; fields it leaves out follow underneath.
 */
export default function EntryForm({ ruleSet, kind, value, onChange, errors = [], derived = null, optionsFor = null }) {
  const k = ruleSet.kind(kind);
  const errs = errorsByPath(errors);
  const ctx = { kind, derived, optionsFor };
  const field = (name) => (
    <Field key={name} ruleSet={ruleSet} spec={k.fields[name]} path={name} value={value[name]} errs={errs} ctx={ctx}
      onChange={(v) => onChange({ ...value, [name]: v })} />
  );
  const placed = new Set((k.layout ?? []).flatMap((row) => (row.columns ?? []).flat()));
  // Fields marked `hidden` keep their values (imports and name links use them) but are not on the form.
  const shown = (f) => k.fields[f] && !k.fields[f].hidden;
  const rest = Object.keys(k.fields).filter((f) => !placed.has(f) && shown(f));
  return (
    <div className="form">
      {(k.layout ?? []).map((row, i) => (
        <div key={i} className="form-row" style={{ gridTemplateColumns: (row.widths ?? row.columns.map(() => 1)).map((w) => `minmax(0, ${w}fr)`).join(' ') }}>
          {row.columns.map((col, j) => <div key={j} className="form-col">{col.filter(shown).map(field)}</div>)}
        </div>
      ))}
      {rest.map(field)}
    </div>
  );
}

/** Point costs and budget from a record field's `pointBuy` ({points, costs: {score: cost}}). */
function pointBuyOf(spec, value) {
  const costs = spec.pointBuy.costs ?? {};
  const scores = Object.keys(costs).map(Number).sort((a, b) => a - b);
  const vals = Object.values(value ?? {});
  const valid = vals.every((v) => Object.hasOwn(costs, String(v)));
  const spent = valid ? vals.reduce((a, v) => a + costs[String(v)], 0) : null;
  return { costs, min: scores[0], max: scores[scores.length - 1], points: spec.pointBuy.points ?? 0, valid: valid && spent <= (spec.pointBuy.points ?? 0), spent };
}

function Field({ ruleSet, spec, path, value, onChange, errs, ctx = {} }) {
  const s = ruleSet.resolve(spec);
  const label = s.label ?? path.split('.').pop();
  const wide = (s.type === 'text' && s.long) || s.type === 'list' || s.type === 'object' || s.type === 'record';
  const mine = errs[path] ?? [];
  return (
    <div className={wide ? 'field long' : 'field'} data-path={path}>
      <div className="label">{label}{s.required && <span className="bad"> *</span>}</div>
      <div>
        <Input ruleSet={ruleSet} spec={s} path={path} value={value} onChange={onChange} errs={errs} invalid={mine.length > 0} ctx={ctx} />
        {s.help && <div className="muted" style={{ fontSize: 12 }}>{s.help}</div>}
        {mine.map((m, i) => <div key={i} className="error-text">{m}</div>)}
      </div>
    </div>
  );
}

function Input({ ruleSet, spec: s, path, value, onChange, errs, invalid, ctx = {} }) {
  const cls = invalid ? 'invalid' : undefined;
  const options = s.options != null && !path.includes('.') ? ctx.optionsFor?.(path) : null;
  if (s.type === 'text' && options) {
    return (
      <select className={cls} value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{options.length ? '— choose —' : '—'}</option>
        {value && !options.includes(value) && <option value={value}>{value}</option>}
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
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
          {Object.entries(s.fields).filter(([, spec]) => !spec.hidden).map(([f, spec]) => (
            <Field key={f} ruleSet={ruleSet} spec={spec} path={`${path}.${f}`} value={value?.[f]} errs={errs}
              onChange={(v) => onChange({ ...value, [f]: v })} />
          ))}
        </div>
      );
    case 'record': {
      if (s.pointBuy) return <PointBuy ruleSet={ruleSet} spec={s} path={path} value={value} onChange={onChange} errs={errs} ctx={ctx} />;
      const of = ruleSet.resolve(s.of);
      return (
        <div className={s.rows ? 'record rows' : 'record'}>
          {ruleSet.enums[s.keys].values.map((e) => (
            <label key={e.id} title={e.name}>
              <span>{s.rows ? (e.name ?? e.abbr ?? e.id) : (e.abbr ?? e.name ?? e.id)}</span>
              <span className="row" style={{ gap: 8 }}>
                <Input ruleSet={ruleSet} spec={of} path={`${path}.${e.id}`} value={value?.[e.id]} errs={errs}
                  invalid={!!errs[`${path}.${e.id}`]} onChange={(v) => onChange({ ...value, [e.id]: v })} />
                <Shows ruleSet={ruleSet} spec={s} ctx={ctx} k={e.id} />
              </span>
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
    case 'ref':
      return s.kind
        ? <Picker cls={cls} url={`/datasets/${encodeURIComponent(ruleSet.id)}/${s.kind}`} value={value} onChange={onChange}
            none={`No ${(ruleSet.kinds[s.kind]?.label ?? s.kind).toLowerCase()}`} label={(x) => x.title} />
        : <input className={cls} value={value ?? ''} placeholder="Entry id" onChange={(e) => onChange(e.target.value || null)} />;
    case 'asset':
      return <Picker cls={cls} url={`/library/all${s.accept ? `?kind=${s.accept}` : ''}`} value={value} onChange={onChange}
        none="None" label={(x) => x.name} />;
    default:
      return <span className="bad">Unknown field type {s.type}</span>;
  }
}

/** The derived values a record field `shows` beside each of its parts (the final score and modifier). */
function Shows({ ruleSet, spec, ctx, k }) {
  if (!spec.shows || !ctx.derived) return null;
  const parts = [].concat(spec.shows).map((d) => {
    const v = ctx.derived[d]?.[k];
    if (v == null) return null;
    const signed = ruleSet.kinds[ctx.kind]?.derived?.[d]?.format === 'signed' && typeof v === 'number';
    return signed ? (v >= 0 ? `+${v}` : String(v)) : String(v);
  }).filter((x) => x != null);
  return parts.length ? <span className="shows">{parts.join(' · ')}</span> : null;
}

/**
 * Ability scores by point buy (the field's `pointBuy`: points to spend and the cost of each score), or typed in
 * (rolled or imported scores). It opens in point buy when the scores fit it.
 */
function PointBuy({ ruleSet, spec: s, path, value, onChange, errs, ctx }) {
  const pb = pointBuyOf(s, value);
  const [manual, setManual] = useState(!pb.valid);
  const of = ruleSet.resolve(s.of);
  const keys = ruleSet.enums[s.keys].values;
  const left = pb.spent == null ? null : pb.points - pb.spent;
  const step = (id, d) => {
    const next = (value?.[id] ?? pb.min) + d;
    if (next < pb.min || next > pb.max) return;
    const after = { ...value, [id]: next };
    const spent = Object.values(after).reduce((a, v) => a + (pb.costs[String(v)] ?? Infinity), 0);
    if (spent <= pb.points) onChange(after);
  };
  return (
    <div className="pointbuy">
      <div className="record rows">
        {keys.map((e) => {
          const v = value?.[e.id];
          return (
            <div key={e.id} className="rec" title={e.name}>
              <span>{e.name ?? e.abbr ?? e.id}</span>
              <span className="row" style={{ gap: 6 }}>
                {manual
                  ? <Input ruleSet={ruleSet} spec={of} path={`${path}.${e.id}`} value={v} errs={errs}
                      invalid={!!errs[`${path}.${e.id}`]} onChange={(x) => onChange({ ...value, [e.id]: x })} />
                  : <>
                      <button className="btn small" disabled={v <= pb.min} onClick={(ev) => { ev.preventDefault(); step(e.id, -1); }}>−</button>
                      <b style={{ minWidth: 22, textAlign: 'center' }}>{v}</b>
                      <button className="btn small" disabled={v >= pb.max} onClick={(ev) => { ev.preventDefault(); step(e.id, 1); }}>+</button>
                      <span className="muted" style={{ fontSize: 12, minWidth: 44 }}>{pb.costs[String(v)] ?? '?'} pts</span>
                    </>}
                <Shows ruleSet={ruleSet} spec={s} ctx={ctx} k={e.id} />
              </span>
            </div>
          );
        })}
      </div>
      {/* Under the scores, so they line up with fields beside them (background increases, saves). */}
      <div className="row" style={{ gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
        <button className={manual ? 'btn small' : 'btn small primary'} onClick={() => { setManual(false); if (!pb.valid) onChange(Object.fromEntries(keys.map((e) => [e.id, pb.min]))); }}>Point buy</button>
        <button className={manual ? 'btn small primary' : 'btn small'} onClick={() => setManual(true)}>Type them in</button>
        {!manual && <span className={left === 0 ? 'muted' : ''}>{left ?? '—'} of {pb.points} points left</span>}
      </div>
    </div>
  );
}
