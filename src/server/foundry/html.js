// Turns the HTML Foundry stores (journal pages, item and actor descriptions) into the small Markdown that story
// pages use: headings, paragraphs, lists, bold and italic. Everything else becomes plain text. Foundry's
// enrichers (@UUID[...]{Label}, [[/r 1d20]]) become their label or their dice.

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', times: '×', minus: '−', deg: '°', frac12: '½', frac14: '¼', frac34: '¾' };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Foundry's text enrichers, which can appear in HTML and in Markdown. */
export function stripEnrichers(s) {
  return s
    .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, '$1')                 // @UUID[...]{Label}
    .replace(/@\w+\[([^\]]*)\]/g, (m, inner) => lastPart(inner)) // @UUID[Compendium.x.y.Item.id] -> id-ish name
    .replace(/&Reference\[([^\]]*)\](\{([^}]*)\})?/g, (m, a, b, label) => label ?? a)
    .replace(/\[\[\/(?:r|roll|gmr|br|pr|damage)\s+([^\]]*?)\]\](\{([^}]*)\})?/gi, (m, f, b, label) => label ?? f.trim())
    .replace(/\[\[\/(\w+)\s*([^\]]*)\]\](\{([^}]*)\})?/g, (m, cmd, args, b, label) => label ?? `${cmd} ${args}`.trim())
    .replace(/\[\[([^\]]*)\]\]/g, '$1');
}

function lastPart(ref) {
  const name = ref.split('.').pop() ?? '';
  return /^[A-Za-z0-9]{16}$/.test(name) ? '' : name;
}

export function htmlToMarkdown(html) {
  if (!html) return '';
  let s = String(html)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r/g, '')
    .replace(/\s*\n\s*/g, ' ') // source line breaks are just spaces in HTML
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(strong|b)(\s[^>]*)?>/gi, '**')
    .replace(/<\/?(em|i)(\s[^>]*)?>/gi, '*')
    .replace(/<h([1-6])(\s[^>]*)?>/gi, (m, n) => `\n\n${'#'.repeat(Math.min(3, Number(n)))} `)
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<li(\s[^>]*)?>/gi, '\n- ')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<\/?(p|div|section|article|aside|header|footer|figure|figcaption|blockquote|ul|ol|table|thead|tbody|tr|hr|dl|dd|dt)(\s[^>]*)?\/?>/gi, '\n\n')
    .replace(/<[^>]*>/g, '');
  s = stripEnrichers(decodeEntities(s));
  // Tidy: no empty emphasis, no spaces at line ends, at most one blank line, list items kept together.
  s = s.replace(/\*\*\s*\*\*/g, '').replace(/(^|[^*])\*\s+\*(?!\*)/g, '$1');
  const lines = s.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').replace(/\s*\|\s*$/, '').trim());
  const out = [];
  for (const l of lines) {
    if (!l) { if (out.length && out[out.length - 1] !== '') out.push(''); continue; }
    if (l.startsWith('- ') && out.length >= 2 && out[out.length - 1] === '' && out[out.length - 2].startsWith('- ')) out.pop();
    if (l === '-') continue;
    out.push(l);
  }
  while (out.length && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}
