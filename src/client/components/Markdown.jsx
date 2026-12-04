// A small, safe Markdown view for story pages: headings, paragraphs, lists, bold, italic, code. It builds React
// elements, never HTML strings, so page text can't inject markup.
function inline(text, key = 0) {
  const out = [];
  const re = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  let last = 0, m, i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    if (t.startsWith('**')) out.push(<strong key={`${key}-${i++}`}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={`${key}-${i++}`}>{t.slice(1, -1)}</code>);
    else out.push(<em key={`${key}-${i++}`}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export default function Markdown({ text = '' }) {
  const blocks = [];
  let para = [], items = null;
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '), blocks.length)}</p>);
    if (items) blocks.push(<ul key={blocks.length}>{items.map((x, i) => <li key={i}>{inline(x, i)}</li>)}</ul>);
    para = []; items = null;
  };
  for (const line of text.split('\n')) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    const li = /^\s*[-*]\s+(.*)$/.exec(line);
    if (h) { flush(); const H = `h${h[1].length + 1}`; blocks.push(<H key={blocks.length}>{inline(h[2])}</H>); }
    else if (li) { if (para.length) flush(); (items ??= []).push(li[1]); }
    else if (!line.trim()) flush();
    else { if (items) flush(); para.push(line.trim()); }
  }
  flush();
  return <div className="markdown">{blocks}</div>;
}
