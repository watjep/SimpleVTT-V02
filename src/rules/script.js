// VTT Script: the small rules language every Rule Set formula, check and roll is written in.
//
// A script is zero or more `let name = expr;` lines and then one expression:
//   let base = floor((score - 10) / 2);
//   if base > 0 then base else 0
//
// Values: numbers, strings, true/false/null, lists [1, 2], records {a: 1}, dice (2d6, 1d20 + 3, 2d20kh1)
// and functions (x => x * 2). Operators: + - * / %, < <= > >= == !=, and or not, ?? (null default),
// `if c then a else b` and `c ? a : b`, member access a.b, index a[b], calls f(x). # starts a comment.
//
// Scripts run sandboxed: they see only the names their environment gives them, can read own properties of
// plain data, and have a step budget so a runaway recursion stops with an error instead of hanging.

export class ScriptError extends Error {
  constructor(message, pos = null) {
    super(pos == null ? message : `${message} (at ${pos})`);
    this.name = 'ScriptError';
    this.pos = pos;
  }
}

// ---- Dice ------------------------------------------------------------------------------------
/** A dice expression: dice terms plus a flat modifier. Immutable. */
export class Dice {
  /** @param {{count: number, sides: number, keep?: {high: boolean, n: number}}[]} terms */
  constructor(terms, mod = 0) {
    this.terms = terms;
    this.mod = mod;
    Object.freeze(this);
  }
  plus(n) { return new Dice(this.terms, this.mod + n); }
  add(d) { return new Dice([...this.terms, ...d.terms], this.mod + d.mod); }
  toString() {
    const t = this.terms.map((x, i) => `${x.neg ? (i ? ' - ' : '-') : i ? ' + ' : ''}${x.count}d${x.sides}${x.keep ? `k${x.keep.high ? 'h' : 'l'}${x.keep.n}` : ''}`).join('');
    if (!t) return String(this.mod);
    return this.mod > 0 ? `${t} + ${this.mod}` : this.mod < 0 ? `${t} - ${-this.mod}` : t;
  }
  /** Lowest, highest and average total. */
  stats() {
    let min = this.mod, max = this.mod, avg = this.mod;
    for (const t of this.terms) {
      const n = t.keep ? t.keep.n : t.count;
      const a = t.keep ? keepAverage(t) : (n * (t.sides + 1)) / 2;
      // A negative term (a penalty such as -1d4) takes away from the total.
      if (t.neg) { min -= n * t.sides; max -= n; avg -= a; } else { min += n; max += n * t.sides; avg += a; }
    }
    return { min, max, avg };
  }
  /** Rolls it. `rng()` returns a number in [0, 1). */
  roll(rng = Math.random) {
    let total = this.mod;
    const parts = this.terms.map((t) => {
      const rolls = Array.from({ length: t.count }, () => 1 + Math.floor(rng() * t.sides));
      let kept = rolls.map((_, i) => i);
      if (t.keep) {
        kept = [...kept].sort((a, b) => (t.keep.high ? rolls[b] - rolls[a] : rolls[a] - rolls[b])).slice(0, t.keep.n);
      }
      const sum = kept.reduce((s, i) => s + rolls[i], 0);
      total += t.neg ? -sum : sum;
      return { count: t.count, sides: t.sides, rolls, kept: kept.sort((a, b) => a - b), sum: t.neg ? -sum : sum, ...(t.neg ? { neg: true } : {}) };
    });
    return { dice: this.toString(), total, parts, mod: this.mod };
  }
}

/** Average of NdS keep-highest/lowest k, by exact enumeration for small pools, else a sampled estimate. */
function keepAverage(t) {
  const { count, sides, keep } = t;
  if (sides ** count <= 50000) {
    let sum = 0, n = 0;
    const rolls = new Array(count).fill(1);
    for (;;) {
      const s = [...rolls].sort((a, b) => (keep.high ? b - a : a - b));
      sum += s.slice(0, keep.n).reduce((a, b) => a + b, 0);
      n++;
      let i = 0;
      while (i < count && rolls[i] === sides) rolls[i++] = 1;
      if (i === count) break;
      rolls[i]++;
    }
    return sum / n;
  }
  let seed = 1;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let sum = 0;
  for (let k = 0; k < 20000; k++) sum += new Dice([t]).roll(rng).total;
  return sum / 20000;
}

const DICE_RE = /^(\d+)d(\d+)(?:k([hl])(\d+))?/;

/** Parses plain dice notation such as "2d6+3", "1d8 + 1d6 - 1" or "-1d4" (no other operators). Null if it isn't dice. */
export function parseDice(text) {
  const s = String(text).replace(/\s+/g, '');
  if (!s) return null;
  const terms = [];
  let mod = 0, i = 0, sign = 1;
  if (s[0] === '+' || s[0] === '-') { sign = s[0] === '-' ? -1 : 1; i = 1; }
  for (;;) {
    const rest = s.slice(i);
    const m = DICE_RE.exec(rest);
    if (m) {
      const t = diceTerm(Number(m[1]), Number(m[2]), m[3], m[4]);
      if (!t) return null;
      terms.push(sign < 0 ? { ...t, neg: true } : t);
      i += m[0].length;
    } else {
      const n = /^\d+/.exec(rest);
      if (!n) return null;
      mod += sign * Number(n[0]);
      i += n[0].length;
    }
    if (i === s.length) break;
    if (s[i] !== '+' && s[i] !== '-') return null;
    sign = s[i] === '-' ? -1 : 1;
    i++;
  }
  return new Dice(terms, mod);
}

function diceTerm(count, sides, k, n) {
  if (count < 1 || count > 100 || sides < 1 || sides > 1000) return null;
  const t = { count, sides };
  if (k) {
    const keep = Number(n);
    if (keep < 1 || keep > count) return null;
    t.keep = { high: k === 'h', n: keep };
  }
  return Object.freeze(t);
}

// ---- Lexer -----------------------------------------------------------------------------------
const KEYWORDS = new Set(['let', 'if', 'then', 'else', 'and', 'or', 'not', 'true', 'false', 'null']);
const PUNCT = ['=>', '==', '!=', '<=', '>=', '&&', '||', '??', '+', '-', '*', '/', '%', '<', '>', '(', ')', '[', ']',
  '{', '}', ',', '.', ':', ';', '=', '!', '?'];

function lex(src) {
  const out = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === '#') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (/\s/.test(c)) { i++; continue; }
    const start = i;
    if (/[0-9]/.test(c)) {
      const dm = DICE_RE.exec(src.slice(i));
      if (dm && !/[A-Za-z0-9_]/.test(src[i + dm[0].length] ?? '')) {
        const t = diceTerm(Number(dm[1]), Number(dm[2]), dm[3], dm[4]);
        if (!t) throw new ScriptError(`Bad dice "${dm[0]}"`, start);
        out.push({ t: 'dice', v: new Dice([t]), pos: start });
        i += dm[0].length;
        continue;
      }
      const m = /^\d+(\.\d+)?/.exec(src.slice(i));
      out.push({ t: 'num', v: Number(m[0]), pos: start });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
      out.push({ t: KEYWORDS.has(m[0]) ? m[0] : 'name', v: m[0], pos: start });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let s = '';
      i++;
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\' && i + 1 < src.length) { i++; s += src[i] === 'n' ? '\n' : src[i]; } else s += src[i];
        i++;
      }
      if (i >= src.length) throw new ScriptError('Unclosed string', start);
      i++;
      out.push({ t: 'str', v: s, pos: start });
      continue;
    }
    const p = PUNCT.find((x) => src.startsWith(x, i));
    if (!p) throw new ScriptError(`Unexpected "${c}"`, start);
    out.push({ t: p, pos: start });
    i += p.length;
  }
  out.push({ t: 'eof', pos: src.length });
  return out;
}

// ---- Parser (Pratt) --------------------------------------------------------------------------
const BINARY = {
  '??': 1, or: 2, '||': 2, and: 3, '&&': 3, '==': 4, '!=': 4, '<': 5, '<=': 5, '>': 5, '>=': 5,
  '+': 6, '-': 6, '*': 7, '/': 7, '%': 7,
};

/** Parses a script into a tree. Throws ScriptError. */
export function parse(src) {
  if (typeof src !== 'string') throw new ScriptError('A script must be text');
  const toks = lex(src);
  let k = 0;
  const peek = () => toks[k];
  const next = () => toks[k++];
  const at = (t) => toks[k].t === t;
  const eat = (t) => { if (!at(t)) throw new ScriptError(`Expected "${t}" but found "${toks[k].v ?? toks[k].t}"`, toks[k].pos); return next(); };

  function program() {
    const body = expr(0);
    if (!at('eof')) throw new ScriptError(`Unexpected "${peek().v ?? peek().t}"`, peek().pos);
    return body;
  }

  function isLambdaAhead() {
    // name => ...   or   ( [name {, name}] ) => ...
    if (at('name') && toks[k + 1].t === '=>') return true;
    if (!at('(')) return false;
    let j = k + 1;
    if (toks[j].t === ')') return toks[j + 1].t === '=>';
    for (;;) {
      if (toks[j].t !== 'name') return false;
      j++;
      if (toks[j].t === ',') { j++; continue; }
      if (toks[j].t === ')') return toks[j + 1].t === '=>';
      return false;
    }
  }

  function expr(minPrec) {
    let left;
    if (isLambdaAhead()) return lambda();
    if (at('let')) {
      const pos = next().pos;
      const name = eat('name').v;
      eat('=');
      const value = expr(0);
      eat(';');
      return { k: 'let', name, value, body: expr(0), pos };
    }
    if (at('if')) {
      const pos = next().pos;
      const test = expr(0);
      eat('then');
      const then = expr(0);
      eat('else');
      return { k: 'cond', test, then, else: expr(0), pos };
    }
    left = unary();
    for (;;) {
      const t = peek();
      if (t.t === '?' && minPrec === 0) {
        next();
        const then = expr(0);
        eat(':');
        left = { k: 'cond', test: left, then, else: expr(0), pos: t.pos };
        continue;
      }
      const prec = BINARY[t.t];
      if (!prec || prec < minPrec) break;
      next();
      const right = expr(prec + 1);
      left = { k: 'bin', op: normOp(t.t), left, right, pos: t.pos };
    }
    return left;
  }

  function lambda() {
    const pos = peek().pos;
    const params = [];
    if (at('name')) params.push(next().v);
    else {
      eat('(');
      while (!at(')')) { params.push(eat('name').v); if (!at(')')) eat(','); }
      eat(')');
    }
    eat('=>');
    return { k: 'fn', params, body: expr(0), pos };
  }

  function unary() {
    const t = peek();
    if (t.t === '-' || t.t === 'not' || t.t === '!') {
      next();
      return { k: 'un', op: t.t === '-' ? '-' : 'not', arg: unary(), pos: t.pos };
    }
    return postfix(primary());
  }

  function postfix(node) {
    for (;;) {
      const t = peek();
      if (t.t === '.') { next(); const name = eat('name'); node = { k: 'get', obj: node, key: { k: 'lit', v: name.v }, pos: name.pos }; }
      else if (t.t === '[') { next(); const key = expr(0); eat(']'); node = { k: 'get', obj: node, key, pos: t.pos }; }
      else if (t.t === '(') {
        next();
        const args = [];
        while (!at(')')) { args.push(expr(0)); if (!at(')')) eat(','); }
        eat(')');
        node = { k: 'call', fn: node, args, pos: t.pos };
      } else return node;
    }
  }

  function primary() {
    const t = next();
    switch (t.t) {
      case 'num': case 'str': case 'dice': return { k: 'lit', v: t.v, pos: t.pos };
      case 'true': return { k: 'lit', v: true, pos: t.pos };
      case 'false': return { k: 'lit', v: false, pos: t.pos };
      case 'null': return { k: 'lit', v: null, pos: t.pos };
      case 'name': return { k: 'name', name: t.v, pos: t.pos };
      case '(': { const e = expr(0); eat(')'); return e; }
      case '[': {
        const items = [];
        while (!at(']')) { items.push(expr(0)); if (!at(']')) eat(','); }
        eat(']');
        return { k: 'list', items, pos: t.pos };
      }
      case '{': {
        const entries = [];
        while (!at('}')) {
          const key = at('str') ? next().v : eat('name').v;
          eat(':');
          entries.push([key, expr(0)]);
          if (!at('}')) eat(',');
        }
        eat('}');
        return { k: 'rec', entries, pos: t.pos };
      }
      default: throw new ScriptError(`Unexpected "${t.v ?? t.t}"`, t.pos);
    }
  }

  return program();
}

const normOp = (op) => ({ '||': 'or', '&&': 'and' })[op] ?? op;

/** The free names a script reads (not counting its own lets and parameters). */
export function freeNames(tree) {
  const out = new Set();
  const walk = (n, bound) => {
    if (!n || typeof n !== 'object') return;
    switch (n.k) {
      case 'name': if (!bound.has(n.name)) out.add(n.name); return;
      case 'let': walk(n.value, bound); walk(n.body, new Set([...bound, n.name])); return;
      case 'fn': walk(n.body, new Set([...bound, ...n.params])); return;
      case 'lit': return;
      case 'get': walk(n.obj, bound); walk(n.key, bound); return;
      case 'call': walk(n.fn, bound); n.args.forEach((a) => walk(a, bound)); return;
      case 'list': n.items.forEach((a) => walk(a, bound)); return;
      case 'rec': n.entries.forEach(([, v]) => walk(v, bound)); return;
      case 'bin': walk(n.left, bound); walk(n.right, bound); return;
      case 'un': walk(n.arg, bound); return;
      case 'cond': walk(n.test, bound); walk(n.then, bound); walk(n.else, bound); return;
    }
  };
  walk(tree, new Set());
  return out;
}

// ---- Evaluator -------------------------------------------------------------------------------
/** A function written in script. */
class Closure {
  constructor(params, body, scope, name = null) { this.params = params; this.body = body; this.scope = scope; this.name = name; }
}
/** A function given by the host (builtins, Rule Set functions). `fn(args, run)` where run calls back into scripts. */
export class Native {
  constructor(name, fn) { this.name = name; this.fn = fn; }
}

/**
 * A scope: `lookup(name)` returns {value} or undefined. Scopes chain to a parent.
 * `vars` may be a plain object (own properties) or a function name => {value} | undefined.
 */
export class Scope {
  constructor(vars, parent = null) { this.vars = vars; this.parent = parent; }
  lookup(name) {
    const v = this.vars;
    const hit = typeof v === 'function' ? v(name) : Object.hasOwn(v, name) ? { value: v[name] } : undefined;
    if (hit) return hit;
    return this.parent ? this.parent.lookup(name) : undefined;
  }
  child(vars) { return new Scope(vars, this); }
}

const MAX_STEPS = 200000;
const MAX_DEPTH = 200;

export function typeOf(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'string';
  if (typeof v === 'boolean') return 'boolean';
  if (v instanceof Dice) return 'dice';
  if (v instanceof Closure || v instanceof Native) return 'function';
  if (Array.isArray(v)) return 'list';
  return 'record';
}

/** Runs a parsed tree in a scope. `state` is shared across nested calls for the step budget. */
export function run(tree, scope, state = { steps: 0, depth: 0 }) {
  const ev = (n, s) => {
    if (++state.steps > MAX_STEPS) throw new ScriptError('The script took too many steps');
    switch (n.k) {
      case 'lit': return n.v;
      case 'name': {
        const hit = s.lookup(n.name);
        if (!hit) throw new ScriptError(`Unknown name "${n.name}"`, n.pos);
        return hit.value;
      }
      case 'let': {
        const value = ev(n.value, s);
        if (value instanceof Closure && !value.name) value.name = n.name;
        return ev(n.body, s.child({ [n.name]: value }));
      }
      case 'fn': return new Closure(n.params, n.body, s);
      case 'list': return n.items.map((x) => ev(x, s));
      case 'rec': return Object.fromEntries(n.entries.map(([key, v]) => [key, ev(v, s)]));
      case 'get': return getMember(ev(n.obj, s), ev(n.key, s), n.pos);
      case 'call': {
        const f = ev(n.fn, s);
        return call(f, n.args.map((a) => ev(a, s)), state, n.pos);
      }
      case 'un': {
        const a = ev(n.arg, s);
        if (n.op === 'not') return !truthy(a);
        if (typeof a !== 'number') throw new ScriptError(`Can't negate ${typeOf(a)}`, n.pos);
        return -a;
      }
      case 'cond': return truthy(ev(n.test, s)) ? ev(n.then, s) : ev(n.else, s);
      case 'bin': {
        if (n.op === 'and') { const a = ev(n.left, s); return truthy(a) ? ev(n.right, s) : a; }
        if (n.op === 'or') { const a = ev(n.left, s); return truthy(a) ? a : ev(n.right, s); }
        if (n.op === '??') { const a = ev(n.left, s); return a ?? ev(n.right, s); }
        return binary(n.op, ev(n.left, s), ev(n.right, s), n.pos);
      }
      default: throw new ScriptError(`Unknown node ${n.k}`);
    }
  };
  return ev(tree, scope);
}

/** Calls a script or host function with already-evaluated arguments. */
export function call(f, args, state = { steps: 0, depth: 0 }, pos = null) {
  if (f instanceof Native) return f.fn(args, (g, a) => call(g, a, state, pos));
  if (!(f instanceof Closure)) throw new ScriptError(`${typeOf(f)} is not a function`, pos);
  if (++state.depth > MAX_DEPTH) throw new ScriptError(`Too many nested calls${f.name ? ` in ${f.name}` : ''}`, pos);
  try {
    const vars = Object.create(null);
    f.params.forEach((p, i) => { vars[p] = args[i] ?? null; });
    return run(f.body, f.scope.child(vars), state);
  } finally {
    state.depth--;
  }
}

export function truthy(v) {
  return !(v === false || v === null || v === undefined || v === 0 || v === '');
}

function getMember(obj, key, pos) {
  if (obj === null || obj === undefined) return null;
  if (Array.isArray(obj)) {
    if (key === 'length') return obj.length;
    if (typeof key !== 'number') throw new ScriptError(`A list is indexed by a number, not ${typeOf(key)}`, pos);
    const i = key < 0 ? obj.length + key : key;
    return obj[i] ?? null;
  }
  if (typeof obj === 'string') {
    if (key === 'length') return obj.length;
    throw new ScriptError('Text has only .length', pos);
  }
  if (obj instanceof Dice) {
    if (key === 'mod') return obj.mod;
    if (key === 'count') return obj.terms.reduce((n, t) => n + t.count, 0);
    throw new ScriptError('Dice have only .mod and .count', pos);
  }
  if (typeof obj === 'object' && !(obj instanceof Closure) && !(obj instanceof Native)) {
    const k = String(key);
    return Object.hasOwn(obj, k) ? obj[k] ?? null : null;
  }
  throw new ScriptError(`Can't read "${key}" of ${typeOf(obj)}`, pos);
}

function binary(op, a, b, pos) {
  if (op === '==') return equal(a, b);
  if (op === '!=') return !equal(a, b);
  if (op === '+') {
    if (typeof a === 'number' && typeof b === 'number') return a + b;
    if (a instanceof Dice && typeof b === 'number') return a.plus(b);
    if (typeof a === 'number' && b instanceof Dice) return b.plus(a);
    if (a instanceof Dice && b instanceof Dice) return a.add(b);
    if (typeof a === 'string' || typeof b === 'string') return display(a) + display(b);
    if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b];
    throw new ScriptError(`Can't add ${typeOf(a)} and ${typeOf(b)}`, pos);
  }
  if (op === '-' && a instanceof Dice && typeof b === 'number') return a.plus(-b);
  if (op === '*' && typeof b === 'number' && a instanceof Dice && Number.isInteger(b) && b >= 0) {
    // 2d6 * 2: double the dice (a critical hit), not the modifier.
    return new Dice(a.terms.map((t) => ({ ...t, count: t.count * b })), a.mod);
  }
  if (typeof a !== 'number' || typeof b !== 'number') throw new ScriptError(`"${op}" needs numbers, not ${typeOf(a)} and ${typeOf(b)}`, pos);
  switch (op) {
    case '-': return a - b;
    case '*': return a * b;
    case '/': if (b === 0) throw new ScriptError('Division by zero', pos); return a / b;
    case '%': if (b === 0) throw new ScriptError('Division by zero', pos); return a % b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
  }
  throw new ScriptError(`Unknown operator ${op}`, pos);
}

function equal(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  if (a instanceof Dice && b instanceof Dice) return a.toString() === b.toString();
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (typeOf(a) === 'record' && typeOf(b) === 'record') {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => equal(a[k], b[k]));
  }
  return false;
}

/** A value as text, the way a sheet shows it. */
export function display(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
  if (v instanceof Dice) return v.toString();
  if (v instanceof Closure) return `<function${v.name ? ` ${v.name}` : ''}>`;
  if (v instanceof Native) return `<builtin ${v.name}>`;
  if (Array.isArray(v)) return `[${v.map(display).join(', ')}]`;
  if (typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${k}: ${display(x)}`).join(', ')}}`;
  return String(v);
}

// ---- Builtins --------------------------------------------------------------------------------
const num = (v, name) => {
  if (typeof v !== 'number') throw new ScriptError(`${name} needs a number, not ${typeOf(v)}`);
  return v;
};
const list = (v, name) => {
  if (!Array.isArray(v)) throw new ScriptError(`${name} needs a list, not ${typeOf(v)}`);
  return v;
};
const rec = (v, name) => {
  if (typeOf(v) !== 'record') throw new ScriptError(`${name} needs a record, not ${typeOf(v)}`);
  return v;
};
const nums = (args, name) => (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map((x) => num(x, name));
const diceOf = (v, name) => {
  if (v instanceof Dice) return v;
  if (typeof v === 'number') return new Dice([], v);
  if (typeof v === 'string') { const d = parseDice(v); if (d) return d; }
  throw new ScriptError(`${name} needs dice, not ${typeOf(v)}`);
};

/**
 * The functions every script can call. `rng` is used by roll(); pass a seeded one for repeatable tests.
 */
export function builtins({ rng = Math.random } = {}) {
  const b = (name, fn) => [name, new Native(name, fn)];
  return Object.fromEntries([
    b('floor', ([x]) => Math.floor(num(x, 'floor'))),
    b('ceil', ([x]) => Math.ceil(num(x, 'ceil'))),
    b('round', ([x]) => Math.round(num(x, 'round'))),
    b('abs', ([x]) => Math.abs(num(x, 'abs'))),
    b('min', (a) => { const v = nums(a, 'min'); return v.length ? Math.min(...v) : null; }),
    b('max', (a) => { const v = nums(a, 'max'); return v.length ? Math.max(...v) : null; }),
    b('clamp', ([x, lo, hi]) => Math.min(num(hi, 'clamp'), Math.max(num(lo, 'clamp'), num(x, 'clamp')))),
    b('len', ([x]) => (Array.isArray(x) || typeof x === 'string' ? x.length : Object.keys(rec(x, 'len')).length)),
    b('keys', ([x]) => Object.keys(rec(x, 'keys'))),
    b('values', ([x]) => Object.values(rec(x, 'values'))),
    b('has', ([x, k]) => (Array.isArray(x) ? x.some((y) => equal(y, k)) : typeof x === 'string' ? x.includes(String(k)) : x != null && Object.hasOwn(rec(x, 'has'), String(k)))),
    b('map', ([xs, f], c) => list(xs, 'map').map((x, i) => c(f, [x, i]))),
    b('filter', ([xs, f], c) => list(xs, 'filter').filter((x, i) => truthy(c(f, [x, i])))),
    b('find', ([xs, f], c) => list(xs, 'find').find((x, i) => truthy(c(f, [x, i]))) ?? null),
    b('any', ([xs, f], c) => list(xs, 'any').some((x, i) => truthy(f ? c(f, [x, i]) : x))),
    b('all', ([xs, f], c) => list(xs, 'all').every((x, i) => truthy(f ? c(f, [x, i]) : x))),
    b('count', ([xs, f], c) => (f ? list(xs, 'count').filter((x, i) => truthy(c(f, [x, i]))).length : list(xs, 'count').length)),
    // sum adds numbers, or dice: sum([1d4, 2]) is 1d4 + 2.
    b('sum', ([xs, f], c) => list(xs, 'sum').reduce((s, x, i) => {
      const v = f ? c(f, [x, i]) : x;
      return v instanceof Dice || s instanceof Dice ? binary('+', s, v instanceof Dice ? v : num(v, 'sum')) : s + num(v, 'sum');
    }, 0)),
    b('flat', ([xs]) => list(xs, 'flat').flatMap((x) => (Array.isArray(x) ? x : [x]))),
    b('mapValues', ([x, f], c) => Object.fromEntries(Object.entries(rec(x, 'mapValues')).map(([k, v]) => [k, c(f, [v, k])]))),
    b('record', ([ks, f], c) => Object.fromEntries(list(ks, 'record').map((k) => [String(k), c(f, [k])]))),
    b('seq', ([a, z]) => { const lo = num(a, 'seq'), hi = num(z, 'seq'); if (hi - lo > 10000) throw new ScriptError('seq is too long'); return Array.from({ length: Math.max(0, hi - lo + 1) }, (_, i) => lo + i); }),
    // numberAfter('darkvision 60 ft.', 'darkvision') is 60: the first number after a word (any case), or null.
    b('numberAfter', ([t, w]) => {
      const hay = display(t).toLowerCase(), i = hay.indexOf(display(w).toLowerCase());
      if (i < 0) return null;
      const m = /-?\d+(\.\d+)?/.exec(hay.slice(i + display(w).length, i + display(w).length + 40));
      return m ? Number(m[0]) : null;
    }),
    // firstDice('Hit: 5 (1d6 + 2) slashing') is '1d6 + 2': the first dice in a text, or null.
    b('firstDice', ([t]) => (/\d+d\d+(\s*[+-]\s*\d+(?!d))?/i.exec(display(t ?? ''))?.[0].replace(/\s+/g, ' ') ?? null)),
    b('join', ([xs, sep]) => list(xs, 'join').map(display).join(sep ?? ', ')),
    // Text: lower('Fire') is 'fire'; split('a / b', '/') is ['a', 'b'] (each part trimmed); replace swaps every copy
    // of a text (no patterns); slice works on text and lists (a negative index counts from the end).
    b('lower', ([t]) => display(t).toLowerCase()),
    b('upper', ([t]) => display(t).toUpperCase()),
    b('trim', ([t]) => display(t).trim()),
    b('split', ([t, sep]) => display(t).split(sep == null ? /\s+/ : display(sep)).map((s) => s.trim()).filter(Boolean)),
    b('replace', ([t, from, to]) => (display(from) ? display(t).split(display(from)).join(display(to ?? '')) : display(t))),
    b('slice', ([x, a, z]) => (typeof x === 'string' ? x : list(x, 'slice')).slice(a == null ? 0 : num(a, 'slice'), z == null ? undefined : num(z, 'slice'))),
    b('text', ([x]) => display(x)),
    b('number', ([x]) => { const n = Number(x); return Number.isFinite(n) ? n : null; }),
    b('signed', ([x]) => { const n = num(x, 'signed'); return n >= 0 ? `+${n}` : `−${-n}`; }),
    b('dice', ([n, sides]) => (num(n, 'dice') <= 0 ? new Dice([], 0) : new Dice([diceTerm(num(n, 'dice'), num(sides, 'dice')) ?? (() => { throw new ScriptError('Bad dice'); })()]))),
    b('asDice', ([d]) => diceOf(d, 'asDice')),
    b('roll', ([d]) => diceOf(d, 'roll').roll(rng)),
    b('average', ([d]) => diceOf(d, 'average').stats().avg),
    b('highest', ([d]) => diceOf(d, 'highest').stats().max),
    b('lowest', ([d]) => diceOf(d, 'lowest').stats().min),
    b('typeOf', ([x]) => typeOf(x)),
    b('error', ([m]) => { throw new ScriptError(display(m)); }),
  ]);
}

/** Parses and runs a script once. `vars` may be a Scope or a plain object. */
export function evaluate(src, vars = {}, opts = {}) {
  const scope = vars instanceof Scope ? vars : new Scope(builtins(opts)).child(vars);
  return run(parse(src), scope);
}

/** Fills `{expr}` placeholders in a message. `{{` writes a brace. */
export function template(text, scope) {
  return String(text).replace(/\{\{|\{([^{}]+)\}/g, (m, src) => (m === '{{' ? '{' : display(run(parse(src), scope))));
}

export { Closure };
