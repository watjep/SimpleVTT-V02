// Import a module from a paste, a webpage or a PDF, with or without AI. Without AI, headings split the text into
// story pages. With AI, the GM first sees what would be sent and what it can cost; Claude then sorts the text into
// chapters, rooms and creatures, and reads stat blocks into the Rule Set's kinds. The GM checks it all before
// Create; nothing is made until then.
import { useEffect, useRef, useState } from 'react';
import { api, get, post } from '../api.js';
import { blocksFromText, checkBlocks, plainPages, planPages, statsFor, pageText, PRESENT, creatureKinds } from '../../shared/text-import.js';
import { blocksFromHtml, blocksFromPdf } from '../import-sources.js';

const usd = (micros) => `$${(micros / 1e6).toFixed(micros < 1e6 ? 3 : 2)}`;

export default function TextImport({ rs, onClose, onCreated }) {
  const [step, setStep] = useState('source'); // source | confirm | running | preview
  const [source, setSource] = useState('paste');
  const [ai, setAi] = useState({ on: false });
  const [useAi, setUseAi] = useState(false);
  const [name, setName] = useState('');
  const [paste, setPaste] = useState({ text: '', html: '' });
  const [url, setUrl] = useState('');
  const [blocks, setBlocks] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [plan, setPlan] = useState(null); // {pages, statBlocks, flags, cost}
  const [entries, setEntries] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const stop = useRef(null);
  const pdfInput = useRef(null);

  useEffect(() => { get('/ai').then(setAi).catch(() => {}); }, []);
  useEffect(() => () => stop.current?.abort(), []);
  useEffect(() => {
    // The Data Set's creatures, so a room's goblins can use an existing Goblin entry.
    Promise.all(creatureKinds(rs).map((k) => get(`/datasets/${rs.id}/${k}`).then((r) => r.entries.map((e) => ({ id: e.id, kind: k, title: e.title })))))
      .then((ls) => setEntries(ls.flat())).catch(() => {});
  }, [rs.id]);

  const read = async (fn) => {
    setError(null);
    try {
      const r = await fn();
      const b = checkBlocks(r.blocks);
      setBlocks(b);
      const title = r.title || b.find((x) => x.type === 'heading')?.text || '';
      if (!name && title) setName(title.slice(0, 120));
      setBusy(null);
      return b;
    } catch (e) { setBusy(null); setError(e.message); return null; }
  };
  const readSource = async () => {
    if (source === 'paste') return read(async () => (paste.html ? blocksFromHtml(paste.html) : { blocks: blocksFromText(paste.text), title: '' }));
    if (source === 'webpage') {
      setBusy('Fetching the page…');
      return read(async () => {
        const r = await post('/import/webpage', { url });
        return r.plain ? { blocks: blocksFromText(r.html), title: '' } : blocksFromHtml(r.html);
      });
    }
    return blocks;
  };
  const openPdf = async (file) => {
    if (!file) return;
    setBusy(`Reading ${file.name}…`);
    await read(async () => blocksFromPdf(await file.arrayBuffer(), (p, n) => setBusy(`Reading ${file.name}: page ${p} of ${n}…`)));
  };

  const next = async () => {
    const b = await readSource();
    if (!b) return;
    if (!useAi) {
      setPlan({ pages: plainPages(b).map((p, i) => ({ ...p, key: i, creatures: [] })), statBlocks: [], flags: [] });
      setStep('preview');
      return;
    }
    try { setEstimate(await post('/import/ai/estimate', { ruleSetId: rs.id, blocks: b })); setStep('confirm'); } catch (e) { setError(e.message); }
  };

  const send = async () => {
    setError(null);
    setStep('running');
    stop.current = new AbortController();
    try {
      const r = await api('POST', '/import/ai', { ruleSetId: rs.id, blocks, confirmed: estimate.max }, { signal: stop.current.signal });
      const statBlocks = r.plan.statBlocks;
      const pages = planPages(blocks, r.plan).map((p, i) => ({
        ...p, key: i,
        creatures: p.creatures.map((c) => {
          const s = statsFor(c, statBlocks, entries);
          return { ...c, stats: s?.statBlock ? `sb${statBlocks.indexOf(s.statBlock)}` : s?.entry ? s.entry.id : '' };
        }),
      }));
      setPlan({ pages, statBlocks, flags: r.plan.flags, cost: r.cost, left: r.left });
      setStep('preview');
    } catch (e) {
      setStep('confirm');
      setError(e.name === 'AbortError' ? 'The AI import was cancelled. Work already done may still be charged.' : e.message);
    } finally { stop.current = null; }
  };
  const cancel = () => stop.current?.abort();

  const create = async () => {
    setError(null);
    setBusy('Creating the module…');
    try {
      const used = plan.statBlocks.map((s, i) => ({ s, i })).filter(({ s }) => s.use);
      const r = await post('/import/text', {
        ruleSetId: rs.id, name, blocks,
        pages: plan.pages.map((p) => ({
          title: p.title, blocks: p.blocks,
          creatures: p.creatures.map((c) => ({ name: c.name, state: c.state, count: c.count, entry: c.stats && (!c.stats.startsWith('sb') || plan.statBlocks[Number(c.stats.slice(2))]?.use) ? c.stats : null })),
        })),
        entries: used.map(({ s, i }) => ({ key: `sb${i}`, kind: s.kind, data: s.data })),
      });
      onCreated(r);
    } catch (e) { setError(e.message); } finally { setBusy(null); }
  };

  const setPage = (key, fn) => setPlan((pl) => ({ ...pl, pages: pl.pages.map((p) => (p.key === key ? fn(p) : p)) }));
  const missing = plan && (!name.trim() || plan.pages.some((p) => !p.title.trim()));

  return (
    <div className="text-import">
      <div className="row" style={{ marginBottom: 12 }}>
        <h2 className="grow" style={{ margin: 0 }}>Import text</h2>
        <button className="btn" onClick={() => { cancel(); onClose(); }}>Close</button>
      </div>
      {error && <div className="card bad">{error}</div>}
      {busy && <div className="card">{busy}</div>}

      {step === 'source' && (
        <div className="card">
          <div className="tabs">
            {[['paste', 'Paste'], ['webpage', 'Webpage'], ['pdf', 'PDF']].map(([k, l]) => (
              <button key={k} className={source === k ? 'tab active' : 'tab'} onClick={() => { setSource(k); setBlocks(null); setError(null); }}>{l}</button>
            ))}
          </div>
          {source === 'paste' && (
            <label className="import-field"><span>Paste the adventure's text. Headings in pasted pages stay headings; in plain text, start a heading line with #.</span>
              <textarea rows={12} value={paste.text} placeholder="# Chapter 1&#10;&#10;## 1. Entrance&#10;&#10;Two goblins guard the door…"
                onChange={(e) => setPaste({ text: e.target.value, html: '' })}
                onPaste={(e) => { const html = e.clipboardData.getData('text/html'); if (html) { e.preventDefault(); setPaste({ html, text: e.clipboardData.getData('text/plain') }); } }} />
              {paste.html && <span className="muted">Pasted with its formatting; headings are kept. <button className="btn small" onClick={() => setPaste({ text: paste.text, html: '' })}>Use plain text</button></span>}
            </label>
          )}
          {source === 'webpage' && (
            <label className="import-field"><span>The page's address. The server fetches it; only public sites can be read.</span>
              <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
            </label>
          )}
          {source === 'pdf' && (
            <div className="import-field"><span>The PDF is read in this browser; its text and headings are kept, pictures are not yet.</span>
              <div className="row"><button className="btn" onClick={() => pdfInput.current.click()}>Choose PDF…</button>{blocks && <span className="muted">{blocks.length} blocks of text read.</span>}</div>
              <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={(e) => { openPdf(e.target.files[0]); e.target.value = ''; }} />
            </div>
          )}
          <label className="import-field"><span>Module name</span><input value={name} onChange={(e) => setName(e.target.value)} placeholder="From the first heading if left empty" /></label>
          {ai.on ? (
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', margin: '10px 0' }}><input type="checkbox" checked={useAi} onChange={(e) => setUseAi(e.target.checked)} style={{ marginTop: 3 }} />
              <span><strong>Use AI</strong>: Claude sorts the text into chapters, rooms and creatures, and reads stat blocks into {rs.name} entries. You confirm the cost first.</span></label>
          ) : <p className="muted">AI import is off on this server (it needs an Anthropic API key). Without it, headings split the text into story pages.</p>}
          <button className="btn primary" disabled={!!busy || (source === 'paste' && !paste.text && !paste.html) || (source === 'webpage' && !url) || (source === 'pdf' && !blocks)} onClick={next}>Next</button>
        </div>
      )}

      {step === 'confirm' && estimate && (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Send this to Claude?</h3>
          <p>{estimate.blocks} blocks of text ({estimate.chars < 10000 ? estimate.chars.toLocaleString() : `${Math.round(estimate.chars / 1000)}k`} characters), about {Math.round(estimate.inputTokens / 1000)}k tokens. No pictures are sent.</p>
          <p>Estimated cost <strong>{usd(estimate.estimate)}</strong>; at most <strong>{usd(estimate.max)}</strong>. This server has {usd(estimate.left)} of its monthly AI limit left.</p>
          <p className="muted">The text goes to Anthropic. Check that the source's terms allow this. Page text is always copied from the source, never written by Claude; stat blocks Claude reads are marked for you to check.</p>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" onClick={send} disabled={estimate.max > estimate.left}>Send (at most {usd(estimate.max)})</button>
            <button className="btn" onClick={() => setStep('source')}>Back</button>
          </div>
        </div>
      )}

      {step === 'running' && (
        <div className="card row">
          <span className="grow">Claude is reading the text. A long adventure can take several minutes.</span>
          <button className="btn" onClick={cancel}>Cancel</button>
        </div>
      )}

      {step === 'preview' && plan && (
        <>
          <div className="card">
            <div className="row" style={{ gap: 8 }}>
              <label className="import-field grow" style={{ margin: 0 }}><span>Module name</span><input value={name} onChange={(e) => setName(e.target.value)} /></label>
              <button className="btn primary" disabled={missing || !!busy} onClick={create}>Create module</button>
              <button className="btn" onClick={() => { setStep('source'); setPlan(null); }}>Back</button>
            </div>
            <p className="muted" style={{ marginBottom: 0 }}>{plan.pages.length} story pages{plan.statBlocks.length ? `, ${plan.statBlocks.filter((s) => s.use).length} stat blocks as ${rs.name} entries` : ''}.
              {plan.cost != null && ` This AI import cost ${usd(plan.cost)}.`} Rename pages here; move text between pages after Create, in the Module Editor.</p>
          </div>
          {plan.flags.length > 0 && (
            <div className="card">
              <h4 style={{ marginTop: 0 }}>To check ({plan.flags.length})</h4>
              <ul className="flags">{plan.flags.map((f, i) => <li key={i}>{f}</li>)}</ul>
            </div>
          )}
          {plan.statBlocks.length > 0 && (
            <div className="card">
              <h4 style={{ marginTop: 0 }}>Stat blocks</h4>
              {plan.statBlocks.map((s, i) => (
                <div key={i} className="import-stat">
                  <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={s.use} onChange={(e) => setPlan((pl) => ({ ...pl, statBlocks: pl.statBlocks.map((x, j) => (j === i ? { ...x, use: e.target.checked } : x)) }))} />
                    <strong>{s.name}</strong> <span className="muted">{rs.kinds[s.kind]?.label ?? s.kind}, read by Claude: check it in Data Sets after Create</span></label>
                  {s.numbers.length > 0 && <div className="bad">Numbers not in the stat block's text: {s.numbers.join(', ')}</div>}
                  <details><summary className="muted">The stat block's text</summary><pre className="import-text">{pageText(blocks, s.blocks)}</pre></details>
                </div>
              ))}
            </div>
          )}
          {plan.pages.map((p) => (
            <div key={p.key} className="card import-page">
              <input className={p.title.trim() ? 'import-title' : 'import-title missing'} value={p.title} placeholder="Give this page a name"
                onChange={(e) => setPage(p.key, (x) => ({ ...x, title: e.target.value }))} />
              {p.creatures.length > 0 && (
                <table className="import-creatures"><tbody>
                  {p.creatures.map((c, ci) => (
                    <tr key={ci}>
                      <td>{c.name}{c.kind && c.kind.toLowerCase() !== c.name.toLowerCase() && <span className="muted"> ({c.kind})</span>}</td>
                      <td className="muted">{c.state}</td>
                      <td>{PRESENT.has(c.state) && <input type="number" min="0" max="100" className={c.count == null ? 'count missing' : 'count'} value={c.count ?? ''} placeholder="?"
                        onChange={(e) => setPage(p.key, (x) => ({ ...x, creatures: x.creatures.map((y, j) => (j === ci ? { ...y, count: e.target.value === '' ? null : Math.max(0, Math.min(100, Math.round(Number(e.target.value)))) } : y)) }))} />}</td>
                      <td><select value={c.stats ?? ''} onChange={(e) => setPage(p.key, (x) => ({ ...x, creatures: x.creatures.map((y, j) => (j === ci ? { ...y, stats: e.target.value } : y)) }))}>
                        <option value="">No stats</option>
                        {plan.statBlocks.map((s, i) => s.use && <option key={`sb${i}`} value={`sb${i}`}>{s.name} (stat block)</option>)}
                        {entries.map((e) => <option key={e.id} value={e.id}>{e.title} (Data Set)</option>)}
                      </select></td>
                    </tr>
                  ))}
                </tbody></table>
              )}
              <details><summary className="muted">{p.blocks.length} block{p.blocks.length === 1 ? '' : 's'} of text</summary><pre className="import-text">{pageText(blocks, p.blocks) || '(no text)'}</pre></details>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
