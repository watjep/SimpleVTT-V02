import { useEffect, useRef, useState } from 'react';
import { get, post, put, del } from '../api.js';
import { readPdfFields } from '../import-sources.js';
import EntryForm from '../components/EntryForm.jsx';
import { DerivedPanel, ProblemsPanel, RollPanel } from '../components/EntryPanels.jsx';

/** A name as entries are matched by: any case, no marks such as "[R]", single spaces. */
const nameKey = (n) => String(n ?? '').toLowerCase().replace(/\[[a-z]\]/g, '').replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/**
 * The Data Sets: entries of every kind, each in a form the Rule Set describes. With `only` ({kind, id}) it shows just
 * that one entry's sheet, with a Close button calling `onClose` (Play opens a token's sheet this way).
 */
export default function DataSetsArea({ ruleSet: rs, session, only = null, onClose = null }) {
  const kinds = Object.keys(rs?.kinds ?? {});
  const [kind, setKind] = useState(only?.kind ?? kinds[0]);
  const [entries, setEntries] = useState([]);
  const [counts, setCounts] = useState({});
  const [editing, setEditing] = useState(null); // {id, version, value, owner}
  const [error, setError] = useState(null);
  const [imported, setImported] = useState(null); // {file, problems} for the entry being edited, from a sheet import
  const [busy, setBusy] = useState(false);
  const [catalogs, setCatalogs] = useState([]); // bundled with the Rule Set, GMs only
  const [loading, setLoading] = useState(null); // the catalog being added
  const [catalogNote, setCatalogNote] = useState(null);
  const [sortBy, setSortBy] = useState(''); // '' sorts by title; otherwise a field the kind's `list.sort` names
  const [filters, setFilters] = useState({}); // {field: enum value} from the kind's `list.filter`
  // Entries the one being edited links to (a character's class, weapons and spells, and what those link to), so
  // the values the Rule Set works out can use them: {id: {id, kind, title, data}}.
  const [linked, setLinked] = useState({});
  const [players, setPlayers] = useState([]); // GMs: who an entry can be given to (the accounts in their games)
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
  /** Adds a catalog's missing entries; `replace` (a reimport) also overwrites the ones already here. */
  const addCatalog = async (c, replace = false) => {
    if (replace && !confirm(`Reimport ${c.name}? Every entry of it already in the Data Set is replaced with the catalog's version, so changes you made to them are lost. Entries you made yourself are not touched.`)) return;
    setError(null); setCatalogNote(null); setLoading(c.id);
    try {
      const r = await post(`${base}/catalogs/${encodeURIComponent(c.id)}`, { replace });
      const added = kindsText(r.added);
      const parts = [added ? `added ${added}` : '', Object.keys(r.replaced ?? {}).length ? `refreshed ${kindsText(r.replaced)}` : '',
        Object.keys(r.kept).length ? `kept the ${kindsText(r.kept)} already here` : ''].filter(Boolean);
      setCatalogNote(`${c.name}: ${parts.join('; ') || 'nothing new to add'}.`);
      await refresh();
    } catch (e) { setError(e.message); } finally { setLoading(null); }
  };
  useEffect(() => { setSortBy(''); setFilters({}); }, [rs?.id, k]);
  useEffect(() => { if (rs && gm) get(`${base}/players`).then((r) => setPlayers(r.players)).catch(() => setPlayers([])); }, [rs?.id, gm]);
  /** Give to player: the GM hands the open entry to an account in one of their games. */
  const giveTo = async (accountId) => {
    const to = players.find((x) => x.id === accountId);
    if (!to || !confirm(`Give ${rs.titleOf(k, editing.value)} to ${to.name}? ${to.id === session.user.id ? 'It becomes yours again.' : 'They can then see, change and place it at the table, and its token is theirs.'}`)) return;
    setError(null);
    try {
      const e = await put(`${base}/entry/${editing.id}/owner`, { accountId });
      setEditing((x) => (x?.id === e.id ? { ...x, version: e.version, owner: e.owner, ownerId: e.ownerId } : x));
      await refresh();
    } catch (err) { setError(err.message); }
  };
  useEffect(() => {
    if (!rs || !editing) return;
    const want = new Set();
    try { rs.mapRefs(k, editing.value, (kind, id) => { if (typeof id === 'string' && id && !linked[id]) want.add(id); return id; }); } catch { return; }
    if (!want.size) return;
    let live = true;
    Promise.all([...want].map((id) => get(`${base}/entry/${encodeURIComponent(id)}?refs=1`).catch(() => null))).then((found) => {
      if (!live) return;
      const add = {};
      for (const e of found.filter(Boolean)) { add[e.id] = e; Object.assign(add, e.refs ?? {}); }
      setLinked((x) => ({ ...x, ...add }));
    });
    return () => { live = false; };
  }, [rs?.id, k, editing?.value]);
  useEffect(() => { if (rs) { setEditing(null); setImported(null); setError(null); refresh().catch((e) => setError(e.message)); } }, [rs?.id, k]);
  useEffect(() => { if (rs && only?.id) open(only.id); }, [rs?.id, only?.id]);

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

  const setIn = (v, path, x) => {
    if (!path.length) return x;
    const [h, ...rest] = path;
    const copy = Array.isArray(v) ? [...v] : { ...v };
    copy[h] = setIn(v?.[h], rest, x);
    return copy;
  };
  /** Links the refs the kind's onPick rules find empty beside a name that matches an entry's title. */
  const linkByName = async (value) => {
    let todo;
    try { todo = rs.unlinkedByName(k, value); } catch { return value; }
    const lists = {};
    let next = value;
    for (const t of todo) {
      lists[t.kind] ??= (await get(`${base}/${t.kind}`).catch(() => ({ entries: [] }))).entries;
      const hit = lists[t.kind].find((x) => String(x.title).trim().toLowerCase() === t.name.toLowerCase());
      if (hit) next = setIn(next, t.at, hit.id);
    }
    return next;
  };
  /**
   * Fills in the sheet from the entries `value` picks in ref fields the kind's onPick rules watch that `prev` did
   * not (a class on a character's class row: hit die, saving throws, hit points). Returns the filled-in value.
   */
  const fillPicks = async (prev, value) => {
    const picks = rs.picksBetween(k, prev, value);
    if (!picks.length) return value;
    const known = { ...linked };
    const lookup = (kind, id) => known[id] ?? null;
    let next = value;
    for (const pick of picks) {
      if (!known[pick.id]) {
        const e = await get(`${base}/entry/${encodeURIComponent(pick.id)}?refs=1`);
        known[e.id] = e;
        Object.assign(known, e.refs ?? {});
      }
      const e = known[pick.id];
      next = rs.applyPick(k, next, pick, { ...rs.withRefs(e.kind, e.data, lookup, 1), id: e.id, title: e.title }, lookup);
    }
    setLinked((x) => ({ ...x, ...known }));
    return next;
  };
  /** A change in the form, filled in further when it picks an entry (see fillPicks). */
  const edit = async (value) => {
    const prev = editing.value;
    setEditing((x) => ({ ...x, value }));
    try {
      // Fields that follow a worked-out value (Max HP) keep up with the edit, then picked entries fill in the sheet.
      const followed = rs.followChanges(k, prev, value, (kind, id) => linked[id] ?? null);
      const next = await fillPicks(prev, followed);
      if (next !== value) setEditing((x) => (x && x.value === value ? { ...x, value: next } : x));
    } catch (err) { setError(`Could not fill in the sheet from the picked entry: ${err.message}`); }
  };
  /** A new entry: its defaults, with rows that name an entry (the default class row) linked and filled in. */
  const startNew = async () => {
    setImported(null);
    setError(null);
    const value = rs.defaults(k);
    setEditing({ id: null, version: null, value });
    try {
      const next = await fillPicks(value, await linkByName(value));
      if (next !== value) setEditing((x) => (x && !x.id && x.value === value ? { ...x, value: next } : x));
    } catch { /* keep the defaults */ }
  };
  const open = async (id) => {
    setError(null);
    try {
      const e = await get(`${base}/entry/${id}`);
      const value = rs.clean(k, e.data).value;
      setEditing({ id: e.id, version: e.version, owner: e.owner, ownerId: e.ownerId, value });
      setImported(null);
      // A row that names an entry without linking it (a class row saying "Fighter") gets linked, so its rules apply.
      const linkedValue = await linkByName(value);
      if (linkedValue !== value) setEditing((x) => (x?.id === e.id && x.value === value ? { ...x, value: linkedValue } : x));
    } catch (err) { setError(err.message); }
  };
  const v = editing ? rs.validate(k, editing.value) : null;
  const save = async () => {
    setError(null);
    try {
      const e = editing.id
        ? await put(`${base}/entry/${editing.id}`, { data: v.value, version: editing.version })
        : await post(`${base}/${k}`, { data: v.value });
      setEditing({ id: e.id, version: e.version, owner: e.owner, ownerId: e.ownerId, value: rs.clean(k, e.data).value });
      setImported(null);
      await refresh();
    } catch (err) { setError(err.message); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${rs.titleOf(k, editing.value)}?`)) return;
    try { await del(`${base}/entry/${editing.id}`); setEditing(null); await refresh(); } catch (err) { setError(err.message); }
  };

  const withLinks = (value) => { try { return rs.withRefs(k, value, (kind, id) => linked[id] ?? null); } catch { return value; } };
  // The values the Rule Set works out, for fields that show them beside their parts (final ability scores).
  const formDerived = (() => { if (!v) return null; try { return rs.derive(k, withLinks(v.value)).values; } catch { return null; } })();
  // The list's sort and filters, from the kind's `list` in the Rule Set (5e monsters: by CR, by creature type).
  const listSorts = rs.kinds[k]?.list?.sort ?? [];
  const listFilters = rs.kinds[k]?.list?.filter ?? [];
  const fieldLabel = (f) => rs.kinds[k].fields[f]?.label ?? f;
  const fieldText = (f, v) => {
    const spec = rs.kinds[k].fields[f];
    return spec?.type === 'enum' ? (rs.enumValues(spec).find((x) => x.id === v)?.name ?? v) : String(v);
  };
  const sortKey = (f, v) => {
    const spec = rs.kinds[k].fields[f];
    if (spec?.type === 'enum') { const i = rs.enumValues(spec).findIndex((x) => x.id === v); return i < 0 ? Infinity : i; }
    return v;
  };
  const shown = entries
    .filter((e) => listFilters.every((f) => !filters[f] || e.fields?.[f] === filters[f]))
    .sort((a, b) => {
      if (!sortBy) return 0;
      const x = sortKey(sortBy, a.fields?.[sortBy]), y = sortKey(sortBy, b.fields?.[sortBy]);
      return (x < y ? -1 : x > y ? 1 : 0) || a.title.localeCompare(b.title);
    });

  const section = (
    <section className="content">
      {only && (
        <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 8 }}>
          <button className="btn" onClick={onClose}>Close</button>
        </div>
      )}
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
              {gm && editing.id && rs.kinds[k]?.players && players.length > 0 && (
                <label className="row" style={{ gap: 6 }} title="Give to player: who owns this entry. A Player sees and changes their own, and places it at the table.">
                  <span className="muted">Belongs to</span>
                  <select value={editing.ownerId ?? ''} onChange={(e) => giveTo(Number(e.target.value))}>
                    {editing.ownerId != null && !players.some((x) => x.id === editing.ownerId) && <option value={editing.ownerId}>{editing.owner ?? 'Someone else'}</option>}
                    {players.map((x) => <option key={x.id} value={x.id}>{x.id === session.user.id ? `${x.name} (you, GM)` : `${x.name}${x.games.length ? ` (${x.games.join(', ')})` : ''}`}</option>)}
                  </select>
                </label>
              )}
              {editing.id && canWrite && <button className="btn" onClick={remove}>Delete</button>}
              {canWrite && <button className="btn primary" disabled={!v.ok} onClick={save}>Save</button>}
            </div>
            <EntryForm ruleSet={rs} kind={k} value={editing.value} onChange={edit} errors={v.errors}
              derived={formDerived} optionsFor={(f) => rs.fieldOptions(k, f, withLinks(v.value))} />
          </div>
          <div className="side-panel">
            <ProblemsPanel errors={v.errors} />
            <RollPanel key={`${k}-${editing.id}`} ruleSet={rs} kind={k} value={v.value} />
            <DerivedPanel ruleSet={rs} kind={k} value={withLinks(v.value)} />
          </div>
        </div>
      )}
    </section>
  );
  if (only) return <div className="sheet-only">{section}</div>;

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
                  <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                    {have < total
                      ? <button className="btn" disabled={!!loading} onClick={() => addCatalog(c)}>
                          {loading === c.id ? 'Importing…' : have ? `Import the missing ${total - have}` : 'Import'}
                        </button>
                      : <button className="btn" disabled={!!loading} title="Replace this catalog's entries with its own versions again"
                          onClick={() => addCatalog(c, true)}>{loading === c.id ? 'Reimporting…' : 'Reimport'}</button>}
                  </div>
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
          {canWrite && <button className="btn primary" onClick={startNew}>New {rs.kinds[k].label}</button>}
          {canWrite && sheetKinds.has(k) && (
            <>
              <button className="btn" disabled={busy} title={`From a PDF: ${sheetRules.filter((r) => r.kind === k).map((r) => r.label ?? r.kind).join(', ')}`}
                onClick={() => fileInput.current?.click()}>{busy ? 'Reading…' : 'Import sheet…'}</button>
              <input ref={fileInput} type="file" accept="application/pdf,.pdf" hidden
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) importSheet(f); }} />
            </>
          )}
        </div>
        {gm && catalogNote && <p className="muted" style={{ padding: '0 14px' }}>{catalogNote}</p>}
        {(listSorts.length > 0 || listFilters.length > 0) && entries.length > 0 && (
          <div className="list-tools">
            {listSorts.length > 0 && (
              <label>Sort
                <select value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
                  <option value="">{fieldLabel(rs.kinds[k].title ?? 'name')}</option>
                  {listSorts.map((f) => <option key={f} value={f}>{fieldLabel(f)}</option>)}
                </select>
              </label>
            )}
            {listFilters.map((f) => (
              <label key={f}>{fieldLabel(f)}
                <select value={filters[f] ?? ''} onChange={(e) => setFilters((x) => ({ ...x, [f]: e.target.value }))}>
                  <option value="">All</option>
                  {rs.enumValues(rs.kinds[k].fields[f]).filter((v) => entries.some((e) => e.fields?.[f] === v.id))
                    .map((v) => <option key={v.id} value={v.id}>{v.name ?? v.id}</option>)}
                </select>
              </label>
            ))}
            {shown.length !== entries.length && <span className="muted">{shown.length} of {entries.length}</span>}
          </div>
        )}
        {entries.length === 0 && <p className="muted" style={{ padding: '0 14px' }}>No {(rs.kinds[k].plural ?? k).toLowerCase()} yet.</p>}
        {shown.map((e) => (
          <button key={e.id} className={editing?.id === e.id ? 'side-item active' : 'side-item'} onClick={() => open(e.id)}>
            <span>{e.title}</span>
            {sortBy && e.fields?.[sortBy] != null && <span className="muted">{fieldText(sortBy, e.fields[sortBy])}</span>}
            {!sortBy && gm && e.owner && e.owner !== session.user.name && <span className="muted">{e.owner}</span>}
          </button>
        ))}
      </aside>
      {section}
    </div>
  );
}
