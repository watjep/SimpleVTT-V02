// The Rule Set format and the engine that reads it.
//
// A Rule Set is one JSON document that describes a game system as data:
//   enums      closed lists (abilities, skills, damage types), each value with a name and any extra facts
//   tables     lookup data (XP by Challenge Rating, spell slots by level)
//   functions  named VTT Script functions every formula can call (mod(score) = floor((score - 10) / 2))
//   types      reusable field shapes (a block of six ability scores)
//   kinds      the kinds of thing a Data Set holds (character, monster, weapon): stored fields, derived values
//              worked out by formulas, and checks that must hold before an entry is saved
//   rolls      named rolls (an ability check, a saving throw) whose formula gives the dice to roll
//   actions    things a token does at the table (an attack, a saving throw it forces, healing): a formula that
//              rolls dice and says how the live state of tokens changes (each kind's `state`, such as hit points)
//   imports    how outside formats map onto kinds (imports.foundry: Foundry VTT Actors and Items -> entries;
//              imports.pdfForm: filled-in PDF forms such as character sheets -> entries)
//   clock      the game clock: seconds in a round of a fight, and the time a game starts at
//   dice       the quick dice buttons at the table: [{label, formula}]
// A token kind may also have `combat`: the roll it makes for initiative, a formula for initiative ties, and a
// formula for how far it moves in a turn, and `vision`: a formula for how far it sees in the dark (feet), and
// `light`: {bright, dim (feet), color (#rrggbb or null)} formulas for the light it carries.
// Any kind may have `area`: a formula giving the area it covers on a map ({shape: circle|cone|line|square, size,
// width} in feet, or null), so a spell's area can be placed at the table.
// See docs/ruleset-format.md for the full description.

/** The shapes an area on the map can have; see src/shared/areas.js. */
export const AREA_SHAPES = ['circle', 'cone', 'line', 'square'];

import { formHelpers, intOf as formInt, joinText, sections, outline } from './pdf-form.js';
import { parse, freeNames, run, call, builtins, Scope, Closure, Native, Dice, parseDice, template, display, ScriptError, typeOf } from './script.js';

export const FORMAT = 'simplevtt.ruleset/1';

/** Per import format, the names a formula sees besides the Rule Set's own: the outside document and helper functions. */
export const IMPORT_NAMES = {
  foundry: ['doc', 'system', 'items', 'markdown', 'image'],
  pdfForm: ['doc', 'field', 'fieldsLike', 'headingAbove', 'intOf', 'joinText', 'sections', 'outline', 'entryNamed'],
};
/** Per import format, the kinds of document it has (a rule's `from`). */
const IMPORT_FORMATS = { foundry: ['Actor', 'Item'], pdfForm: ['Sheet'] };

export class RuleSetError extends Error {
  constructor(problems) {
    super(`The Rule Set has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n- ${problems.join('\n- ')}`);
    this.name = 'RuleSetError';
    this.problems = problems;
  }
}

const BASE_TYPES = new Set(['text', 'int', 'number', 'bool', 'enum', 'dice', 'list', 'object', 'record', 'ref', 'asset']);
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;
const RESERVED = new Set(['enums', 'tables', 'self', 'kind']);
const ACTION_NAMES = new Set(['actor', 'target']);

/** Loads and checks a Rule Set. Throws RuleSetError listing every problem found. */
export function loadRuleSet(json) {
  const problems = [];
  const p = (m) => problems.push(m);
  if (!json || typeof json !== 'object') throw new RuleSetError(['A Rule Set must be a JSON object']);
  if (json.format !== FORMAT) p(`format must be "${FORMAT}"`);
  for (const k of ['id', 'name', 'version']) if (typeof json[k] !== 'string' || !json[k]) p(`${k} is required`);
  if (json.id && !ID_RE.test(json.id)) p('id may use only lower-case letters, digits, ".", "_" and "-"');

  const enums = json.enums ?? {};
  const tables = json.tables ?? {};
  const functions = json.functions ?? {};
  const types = json.types ?? {};
  const kinds = json.kinds ?? {};
  const rolls = json.rolls ?? {};
  const actions = json.actions ?? {};
  const builtinNames = new Set(Object.keys(builtins()));

  // Enums
  for (const [id, e] of Object.entries(enums)) {
    if (!NAME_RE.test(id)) p(`enum "${id}": its id must be a name (letters, digits, _)`);
    if (!Array.isArray(e.values) || !e.values.length) { p(`enum "${id}" needs a list of values`); continue; }
    const seen = new Set();
    for (const v of e.values) {
      if (typeof v?.id !== 'string' || !v.id) p(`enum "${id}": every value needs an id`);
      else if (seen.has(v.id)) p(`enum "${id}": "${v.id}" appears twice`);
      else seen.add(v.id);
    }
  }
  for (const id of Object.keys(tables)) if (!NAME_RE.test(id)) p(`table "${id}": its id must be a name`);

  /** A spec with named types (types: {...}) replaced by what they stand for. */
  const resolveType = (spec) => {
    let s = spec;
    const seen = new Set();
    while (s && types[s.type] && !seen.has(s.type)) { seen.add(s.type); const { type, ...over } = s; s = { ...types[type], ...over, type: types[type].type }; }
    return s;
  };

  // Fields: walk every spec, checking its type and references.
  const checkSpec = (spec, where, stack = []) => {
    if (!spec || typeof spec !== 'object') { p(`${where}: a field must be an object`); return; }
    const t = spec.type;
    if (types[t]) {
      if (stack.includes(t)) { p(`${where}: type "${t}" refers to itself`); return; }
      checkSpec(types[t], `type "${t}"`, [...stack, t]);
      return;
    }
    if (!BASE_TYPES.has(t)) { p(`${where}: unknown field type "${t}"`); return; }
    if (t === 'enum') {
      if (spec.enum && !enums[spec.enum]) p(`${where}: unknown enum "${spec.enum}"`);
      if (!spec.enum && !Array.isArray(spec.values)) p(`${where}: an enum field names an enum or lists values`);
    }
    if (t === 'record' && !enums[spec.keys]) p(`${where}: a record's keys must name an enum (got "${spec.keys}")`);
    if (t === 'list' || t === 'record') checkSpec(spec.of, `${where}[]`, stack);
    if (t === 'object') {
      if (!spec.fields || typeof spec.fields !== 'object') p(`${where}: an object field needs fields`);
      else for (const [k, f] of Object.entries(spec.fields)) checkSpec(f, `${where}.${k}`, stack);
    }
    if (t === 'ref' && spec.kind && !kinds[spec.kind]) p(`${where}: unknown kind "${spec.kind}"`);
  };
  for (const [id, spec] of Object.entries(types)) {
    if (BASE_TYPES.has(id)) p(`type "${id}" has the name of a built-in type`);
  }

  // Global names: functions, enums, tables.
  const globalNames = new Set([...builtinNames, 'enums', 'tables', ...Object.keys(functions)]);
  const compiled = { functions: {}, kinds: {}, rolls: {} };
  const compile = (src, where, known) => {
    try {
      const tree = parse(src);
      for (const n of freeNames(tree)) if (!known.has(n)) p(`${where}: unknown name "${n}"`);
      return tree;
    } catch (e) {
      p(`${where}: ${e.message}`);
      return null;
    }
  };

  for (const [name, f] of Object.entries(functions)) {
    if (!NAME_RE.test(name)) p(`function "${name}": its name must be a name`);
    if (builtinNames.has(name) || RESERVED.has(name)) p(`function "${name}" has the name of a built-in`);
    const params = f.params ?? [];
    if (!Array.isArray(params) || params.some((x) => !NAME_RE.test(x))) { p(`function "${name}": params must be a list of names`); continue; }
    const tree = compile(f.body, `function "${name}"`, new Set([...globalNames, ...params]));
    if (tree) compiled.functions[name] = { params, tree };
  }

  for (const [id, k] of Object.entries(kinds)) {
    const where = `kind "${id}"`;
    if (!ID_RE.test(id)) p(`${where}: its id must be lower-case letters, digits, "-" or "_"`);
    if (!k.fields || typeof k.fields !== 'object') { p(`${where} needs fields`); continue; }
    for (const [f, spec] of Object.entries(k.fields)) {
      if (!NAME_RE.test(f)) p(`${where}: field "${f}" must be a name`);
      if (globalNames.has(f) || RESERVED.has(f)) p(`${where}: field "${f}" has the name of a function or built-in`);
      checkSpec(spec, `${where} field "${f}"`);
    }
    const derived = k.derived ?? {};
    for (const d of Object.keys(derived)) {
      if (Object.hasOwn(k.fields, d)) p(`${where}: derived "${d}" has the same name as a field`);
      if (globalNames.has(d) || RESERVED.has(d)) p(`${where}: derived "${d}" has the name of a function or built-in`);
    }
    const known = new Set([...globalNames, 'self', ...Object.keys(k.fields), ...Object.keys(derived)]);
    const c = { derived: {}, checks: [] };
    for (const [d, spec] of Object.entries(derived)) {
      const tree = compile(spec.formula, `${where} derived "${d}"`, known);
      if (tree) c.derived[d] = tree;
    }
    // Fights: which roll gives initiative, what breaks ties, and how far the token moves in a turn (feet).
    if (k.combat) {
      const w = `${where} combat`;
      if (k.combat.initiative && !json.rolls?.[k.combat.initiative]) p(`${w}: unknown roll "${k.combat.initiative}"`);
      c.combat = {
        initiative: k.combat.initiative ?? null,
        tiebreak: k.combat.tiebreak ? compile(k.combat.tiebreak, `${w} (tiebreak)`, known) : null,
        speed: k.combat.speed ? compile(k.combat.speed, `${w} (speed)`, known) : null,
      };
    }
    // Vision: how far the token sees without light (darkvision), in feet.
    if (k.vision) {
      c.vision = { darkvision: k.vision.darkvision ? compile(String(k.vision.darkvision), `${where} vision (darkvision)`, known) : null };
      // The light the token carries (a torch, a spell): bright and dim radii in feet, and a color.
      const l = k.vision.light;
      if (l != null) {
        if (typeof l !== 'object' || Array.isArray(l)) p(`${where} vision light: give {bright, dim, color} formulas`);
        else c.vision.light = Object.fromEntries(['bright', 'dim', 'color'].filter((x) => l[x] != null)
          .map((x) => [x, compile(String(l[x]), `${where} vision light (${x})`, known)]));
      }
    }
    if (k.area) c.area = compile(String(k.area), `${where} area`, known);
    // The Data Sets list: fields it can sort by (besides the title) and filter by (enum fields).
    if (k.list) {
      for (const f of [...(k.list.sort ?? []), ...(k.list.filter ?? [])]) if (!Object.hasOwn(k.fields, f)) p(`${where} list: unknown field "${f}"`);
      for (const f of k.list.filter ?? []) if (Object.hasOwn(k.fields, f) && k.fields[f].type !== 'enum') p(`${where} list: filter "${f}" must be an enum field`);
    }
    (k.checks ?? []).forEach((chk, i) => {
      const w = `${where} check ${i + 1}`;
      if (!chk.require || !chk.message) { p(`${w}: a check needs require and message`); return; }
      c.checks.push({
        when: chk.when ? compile(chk.when, `${w} (when)`, known) : null,
        require: compile(chk.require, `${w} (require)`, known),
        message: chk.message,
        path: chk.path ?? null,
      });
    });
    // Picking an entry in a ref field fills in the sheet: `path` names the ref ("classes.*.class"), `formula` returns
    // the fields to set (and `row`, for the object that holds the ref) with `picked`, `row` and `index` known, and
    // `then` returns more fields to set, worked out from the sheet once those are in (derived values included).
    c.onPick = [];
    (k.onPick ?? []).forEach((r, i) => {
      const w = `${where} onPick ${i + 1}`;
      if (typeof r?.path !== 'string' || typeof r.formula !== 'string') { p(`${w}: needs path and formula`); return; }
      const path = r.path.split('.');
      let spec = { type: 'object', fields: k.fields };
      for (const part of path) {
        const s = spec && resolveType(spec);
        spec = part === '*' ? (s?.type === 'list' ? s.of : null) : (s?.type === 'object' ? s.fields[part] : null);
      }
      if (!spec || resolveType(spec).type !== 'ref') { p(`${w}: "${r.path}" is not a ref field`); return; }
      if (r.byName != null && typeof r.byName !== 'string') p(`${w}: byName must be the name of the field beside the ref`);
      c.onPick.push({
        path, byName: r.byName ?? null, kind: resolveType(spec).kind ?? null,
        formula: compile(r.formula, w, new Set([...known, 'picked', 'row', 'index'])),
        then: r.then ? compile(r.then, `${w} (then)`, known) : null,
      });
    });
    // Fields that follow a formula while they hold its value (Max HP follows the class average until it is typed in).
    c.follow = [];
    (k.follow ?? []).forEach((r, i) => {
      const w = `${where} follow ${i + 1}`;
      if (typeof r?.field !== 'string' || typeof r.formula !== 'string') { p(`${w}: needs field and formula`); return; }
      const parts = r.field.split('.');
      let spec = { type: 'object', fields: k.fields };
      for (const part of parts) { const s = resolveType(spec); spec = s?.type === 'object' ? s.fields[part] : null; }
      if (!spec) { p(`${w}: unknown field "${r.field}"`); return; }
      const tree = compile(r.formula, w, known);
      if (tree) c.follow.push({ path: parts, tree });
    });
    // The sheet's layout: rows of columns of field names; fields it leaves out follow underneath.
    if (k.layout != null) {
      if (!Array.isArray(k.layout)) p(`${where}: layout must be a list of rows`);
      else {
        for (const row of k.layout) {
          if (!Array.isArray(row?.columns)) { p(`${where} layout: every row needs columns`); continue; }
          for (const col of row.columns) for (const f of Array.isArray(col) ? col : []) if (!Object.hasOwn(k.fields, f)) p(`${where} layout: unknown field "${f}"`);
        }
      }
    }
    // A top-level field can offer its choices from a formula (`options`, a list of texts: a species' lineages) and
    // show derived values beside its parts (`shows`: the final ability scores beside the point buy).
    c.options = {};
    for (const [f, spec] of Object.entries(k.fields)) {
      if (spec?.options != null) { const t = compile(String(spec.options), `${where} field "${f}" (options)`, known); if (t) c.options[f] = t; }
      for (const d of spec?.shows == null ? [] : [].concat(spec.shows)) if (!Object.hasOwn(derived, d)) p(`${where} field "${f}": shows unknown derived value "${d}"`);
    }
    if (k.title && !Object.hasOwn(k.fields, k.title)) p(`${where}: title "${k.title}" is not one of its fields`);
    // Live state: fields a token keeps at the table (hit points, conditions), started from the entry by `initial`
    // and capped by `cap`, both formulas in the entry's scope.
    c.state = {};
    for (const [f, spec] of Object.entries(k.state ?? {})) {
      const w = `${where} state "${f}"`;
      if (!NAME_RE.test(f)) p(`${w}: its name must be a name`);
      const { initial, cap, bar, effects, ...fieldSpec } = spec ?? {};
      checkSpec(fieldSpec, w);
      if (effects && fieldSpec.type !== 'list') p(`${w}: only a list can hold effects`);
      if (typeof initial !== 'string') { p(`${w} needs an initial formula`); continue; }
      c.state[f] = { spec: fieldSpec, initial: compile(initial, `${w} (initial)`, known), max: cap ? compile(cap, `${w} (cap)`, known) : null, bar: !!bar };
    }
    compiled.kinds[id] = c;
  }

  for (const [id, r] of Object.entries(rolls)) {
    const where = `roll "${id}"`;
    const rk = r.kinds ?? [];
    if (!Array.isArray(rk)) { p(`${where}: kinds must be a list`); continue; }
    for (const k of rk) if (!kinds[k]) p(`${where}: unknown kind "${k}"`);
    const params = r.params ?? {};
    for (const [n, spec] of Object.entries(params)) checkSpec(spec, `${where} param "${n}"`);
    // A roll may only read names that every one of its kinds has.
    const entryNames = rk.filter((k) => kinds[k]).map((k) => new Set([...Object.keys(kinds[k].fields ?? {}), ...Object.keys(kinds[k].derived ?? {})]));
    const shared = entryNames.length ? [...entryNames[0]].filter((n) => entryNames.every((s) => s.has(n))) : [];
    const known = new Set([...globalNames, ...Object.keys(params), ...shared, ...(rk.length ? ['self'] : [])]);
    const tree = compile(r.formula, where, known);
    if (tree) compiled.rolls[id] = tree;
  }

  // Actions: a formula that sees the acting token (`actor`), its target (`target`, when the action has one) and
  // its params, rolls dice with roll(), and gives {text, rolls: [{label, roll}], changes: [{to, set}]}.
  compiled.actions = {};
  for (const [id, a] of Object.entries(actions)) {
    const where = `action "${id}"`;
    if (!NAME_RE.test(id)) p(`${where}: its id must be a name`);
    const ak = a.kinds ?? [];
    if (!Array.isArray(ak) || !ak.length) { p(`${where}: kinds must list the kinds that can do it`); continue; }
    for (const k of ak) if (!kinds[k]) p(`${where}: unknown kind "${k}"`);
    const params = a.params ?? {};
    const options = {};
    for (const [n, spec] of Object.entries(params)) {
      if (!NAME_RE.test(n) || RESERVED.has(n) || ACTION_NAMES.has(n) || globalNames.has(n)) p(`${where} param "${n}" needs a name of its own`);
      if (spec?.type === 'choice') {
        if (typeof spec.options !== 'string') { p(`${where} param "${n}": a choice needs an options formula`); continue; }
        options[n] = compile(spec.options, `${where} param "${n}" (options)`, new Set([...globalNames, 'actor']));
      } else checkSpec(spec, `${where} param "${n}"`);
    }
    const known = new Set([...globalNames, ...Object.keys(params), 'actor', ...(a.target ? ['target'] : [])]);
    const tree = typeof a.formula === 'string' ? compile(a.formula, where, known) : (p(`${where} needs a formula`), null);
    if (tree) compiled.actions[id] = { tree, options };
  }

  // Quick dice: buttons the dice panel shows, each a label and a formula that only uses globals.
  if (json.dice != null) {
    if (!Array.isArray(json.dice)) p('dice: needs a list of {label, formula}');
    else json.dice.forEach((d, i) => {
      if (typeof d?.label !== 'string' || !d.label) p(`dice[${i}]: needs a label`);
      if (typeof d?.formula !== 'string' || !d.formula) p(`dice[${i}]: needs a formula`);
      else compile(d.formula, `dice[${i}].formula`, globalNames);
    });
  }

  // Imports: per outside format, a list of rules {from, when, kind, fields: {field: formula}}; the first rule
  // whose `from` and `when` match a document makes an entry of `kind`.
  compiled.imports = {};
  for (const [format, spec] of Object.entries(json.imports ?? {})) {
    const where = `imports.${format}`;
    if (!IMPORT_FORMATS[format]) { p(`${where}: unknown import format (known: ${Object.keys(IMPORT_FORMATS).join(', ')})`); continue; }
    const known = new Set([...globalNames, ...(IMPORT_NAMES[format] ?? [])]);
    compiled.imports[format] = (Array.isArray(spec?.documents) ? spec.documents : (p(`${where}: needs a list of documents`), [])).map((r, i) => {
      const w = `${where} document ${i + 1}`;
      if (!IMPORT_FORMATS[format].includes(r.from)) p(`${w}: from must be one of ${IMPORT_FORMATS[format].join(', ')}`);
      if (!kinds[r.kind]) { p(`${w}: unknown kind "${r.kind}"`); return null; }
      const fields = {};
      for (const [f, src] of Object.entries(r.fields ?? {})) {
        if (!Object.hasOwn(kinds[r.kind].fields, f)) p(`${w}: kind "${r.kind}" has no field "${f}"`);
        const tree = compile(src, `${w} field "${f}"`, known);
        if (tree) fields[f] = tree;
      }
      return { from: r.from, kind: r.kind, label: r.label ?? null, when: r.when ? compile(r.when, `${w} (when)`, known) : null, fields };
    }).filter(Boolean);
  }

  if (problems.length) throw new RuleSetError(problems);
  return new RuleSet(json, compiled);
}

/** A loaded Rule Set. Build one with loadRuleSet. */
export class RuleSet {
  constructor(json, compiled) {
    this.json = json;
    this.id = json.id;
    this.name = json.name;
    this.version = json.version;
    this.license = json.license ?? null;
    this.compiled = compiled;
    this.enums = Object.fromEntries(Object.entries(json.enums ?? {}).map(([id, e]) => [id, e]));
    this.kinds = json.kinds ?? {};
    this.rolls = json.rolls ?? {};
    this.actions = json.actions ?? {};
    this.functions = json.functions ?? {};
    this.tables = json.tables ?? {};
    this.types = json.types ?? {};
    this._global = null;
  }

  /** The scope every formula starts from: builtins, then enums, tables and the Rule Set's functions. */
  globalScope(opts = {}) {
    if (this._global && !opts.rng) return this._global;
    const vars = Object.create(null);
    vars.enums = Object.fromEntries(Object.entries(this.enums).map(([id, e]) => [id,
      Object.fromEntries(e.values.map((v) => [v.id, v]))]));
    vars.tables = Object.fromEntries(Object.entries(this.tables).map(([id, t]) => [id, t.data]));
    const scope = new Scope(builtins(opts)).child(vars);
    for (const [name, f] of Object.entries(this.compiled.functions)) vars[name] = new Closure(f.params, f.tree, scope, name);
    if (!opts.rng) this._global = scope;
    return scope;
  }

  /** A field spec with named types expanded (one level; nested specs expand as they are walked). */
  resolve(spec) {
    let s = spec;
    const seen = new Set();
    while (s && this.types[s.type] && !seen.has(s.type)) {
      seen.add(s.type);
      const { type, ...over } = s;
      s = { ...this.types[type], ...over, type: this.types[type].type };
    }
    return s;
  }

  /** The values an enum field may take: [{id, name}]. */
  enumValues(spec) {
    const s = this.resolve(spec);
    if (s.enum) return this.enums[s.enum].values;
    return (s.values ?? []).map((v) => (typeof v === 'object' ? v : { id: v, name: String(v) }));
  }

  /** A new value for a field spec. */
  defaultOf(spec) {
    const s = this.resolve(spec);
    if (s.default !== undefined) return structuredClone(s.default);
    if (s.optional) return null;
    switch (s.type) {
      case 'text': case 'dice': return '';
      case 'int': case 'number': return s.min != null && s.min > 0 ? s.min : 0;
      case 'bool': return false;
      case 'enum': return this.enumValues(s)[0]?.id ?? null;
      case 'list': return [];
      case 'object': return Object.fromEntries(Object.entries(s.fields).map(([k, f]) => [k, this.defaultOf(f)]));
      case 'record': return Object.fromEntries(this.enums[s.keys].values.map((v) => [v.id, this.defaultOf(s.of)]));
      default: return null;
    }
  }

  /** A new, empty entry of a kind. */
  defaults(kindId) {
    const k = this.kind(kindId);
    return Object.fromEntries(Object.entries(k.fields).map(([f, spec]) => [f, this.defaultOf(spec)]));
  }

  kind(kindId) {
    const k = this.kinds[kindId];
    if (!k) throw new Error(`Unknown kind "${kindId}"`);
    return k;
  }

  /**
   * Coerces data to a kind's fields. Unknown keys are dropped, missing ones filled with defaults.
   * Returns {value, errors: [{path, message}]}.
   */
  clean(kindId, data) {
    const k = this.kind(kindId);
    const errors = [];
    const value = this.cleanFields(k.fields, data ?? {}, '', errors);
    return { value, errors };
  }

  cleanFields(fields, data, prefix, errors) {
    const src = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    return Object.fromEntries(Object.entries(fields).map(([f, spec]) => [f, this.cleanValue(spec, src[f], prefix + f, errors)]));
  }

  cleanValue(spec, v, path, errors) {
    const s = this.resolve(spec);
    const label = s.label ?? path;
    const err = (message) => { errors.push({ path, message }); return this.defaultOf(s); };
    if (v === undefined) return this.defaultOf(s);
    if (v === null) return s.optional || s.type === 'ref' || s.type === 'asset' ? null : err(`${label} is required`);
    switch (s.type) {
      case 'text': {
        if (typeof v !== 'string') v = String(v);
        if (s.max != null && v.length > s.max) return err(`${label} is longer than ${s.max} characters`);
        if (s.required && !v.trim()) return err(`${label} is required`);
        return v;
      }
      case 'int': case 'number': {
        const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
        if (!Number.isFinite(n)) return err(`${label} must be a number`);
        if (s.type === 'int' && !Number.isInteger(n)) return err(`${label} must be a whole number`);
        if (s.min != null && n < s.min) return err(`${label} must be at least ${s.min}`);
        if (s.max != null && n > s.max) return err(`${label} must be at most ${s.max}`);
        return n;
      }
      case 'bool': return typeof v === 'boolean' ? v : err(`${label} must be yes or no`);
      case 'enum': {
        if (!this.enumValues(s).some((x) => x.id === v)) return err(`${label}: "${v}" is not one of the choices`);
        return v;
      }
      case 'dice': {
        if (typeof v !== 'string') return err(`${label} must be dice such as 1d8+2`);
        if (!v.trim()) return s.required ? err(`${label} is required`) : '';
        return parseDice(v) ? v.trim() : err(`${label}: "${v}" is not dice such as 1d8+2`);
      }
      case 'list': {
        if (!Array.isArray(v)) return err(`${label} must be a list`);
        if (s.max != null && v.length > s.max) return err(`${label} has more than ${s.max} entries`);
        return v.map((x, i) => this.cleanValue(s.of, x, `${path}.${i}`, errors));
      }
      case 'object': return this.cleanFields(s.fields, v, `${path}.`, errors);
      case 'record': {
        const src = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
        return Object.fromEntries(this.enums[s.keys].values.map((e) => [e.id,
          this.cleanValue({ ...s.of, label: `${label}: ${e.name ?? e.id}` }, src[e.id], `${path}.${e.id}`, errors)]));
      }
      case 'ref': case 'asset': return typeof v === 'string' && v ? v : err(`${label} must be an id`);
    }
    return err(`${label}: unknown type`);
  }

  /** The scope a kind's formulas run in: the entry's fields, then its derived values (worked out on first use). */
  entryScope(kindId, value, opts = {}) {
    const k = this.kind(kindId);
    const trees = this.compiled.kinds[kindId].derived;
    const memo = new Map();
    const busy = new Set();
    const state = { steps: 0, depth: 0 };
    const global = this.globalScope(opts);
    let scope;
    const lookup = (name) => {
      if (name === 'self') return { value };
      if (Object.hasOwn(k.fields, name)) return { value: value[name] ?? null };
      if (Object.hasOwn(trees, name)) {
        if (memo.has(name)) return memo.get(name);
        if (busy.has(name)) throw new ScriptError(`"${name}" depends on itself`);
        busy.add(name);
        try {
          const hit = { value: run(trees[name], scope, state) };
          memo.set(name, hit);
          return hit;
        } finally { busy.delete(name); }
      }
      return undefined;
    };
    scope = global.child(lookup);
    return scope;
  }

  /** Every derived value of an entry: {values: {name: value}, errors: {name: message}}. */
  derive(kindId, value, opts = {}) {
    const scope = this.entryScope(kindId, value, opts);
    const values = {}, errors = {};
    for (const name of Object.keys(this.compiled.kinds[kindId].derived)) {
      try { values[name] = scope.lookup(name).value; } catch (e) { errors[name] = e.message; }
    }
    return { values, errors };
  }

  /** The choices a field with `options` offers for this value (refs resolved, as for derive): a list of texts. */
  fieldOptions(kindId, field, value) {
    const tree = this.compiled.kinds[kindId]?.options?.[field];
    if (!tree) return null;
    try {
      const out = run(tree, this.entryScope(kindId, value));
      return Array.isArray(out) ? out.filter((x) => typeof x === 'string' && x) : [];
    } catch { return []; }
  }

  /** The kind's checks on a cleaned value: [{path, message}]. */
  check(kindId, value) {
    const scope = this.entryScope(kindId, value);
    const out = [];
    for (const c of this.compiled.kinds[kindId].checks) {
      try {
        if (c.when && !truthyVal(run(c.when, scope))) continue;
        if (!truthyVal(run(c.require, scope))) out.push({ path: c.path, message: template(c.message, scope) });
      } catch (e) {
        out.push({ path: c.path, message: `A check could not run: ${e.message}` });
      }
    }
    return out;
  }

  /** Clean, then check. {ok, value, errors}. */
  validate(kindId, data) {
    const { value, errors } = this.clean(kindId, data);
    const all = [...errors, ...(errors.length ? [] : this.check(kindId, value))];
    return { ok: all.length === 0, value, errors: all };
  }

  /** The actions a token of this kind can take: [[id, action]]. */
  actionsFor(kindId) {
    return Object.entries(this.actions).filter(([, a]) => (a.kinds ?? []).includes(kindId));
  }

  /** The live state a kind keeps on a token: {field: {spec, bar, effects (the kind its effects come from), label}}. */
  stateSpec(kindId) {
    return Object.fromEntries(Object.entries(this.compiled.kinds[kindId]?.state ?? {}).map(([f, s]) => [f, { spec: s.spec, bar: s.bar, effects: this.kinds[kindId].state[f].effects ?? null, label: s.spec.label ?? f }]));
  }

  /** A token's starting state and its caps, from its entry: {state, max}. */
  initialState(kindId, value, opts = {}) {
    const st = this.compiled.kinds[kindId]?.state ?? {};
    const scope = this.entryScope(kindId, value, opts);
    const state = {}, max = {};
    for (const [f, s] of Object.entries(st)) {
      try { if (s.max) max[f] = run(s.max, scope); } catch { /* no cap */ }
      let v;
      try { v = run(s.initial, scope); } catch { v = undefined; }
      state[f] = this.cleanStateValue(s.spec, v, max[f]);
    }
    return { state, max };
  }

  cleanStateValue(spec, v, max) {
    const errors = [];
    let out = this.cleanValue(spec, v, 'state', errors);
    if (typeof out === 'number' && typeof max === 'number') out = Math.min(out, max);
    if (typeof out === 'number' && spec.min != null) out = Math.max(out, spec.min);
    return out;
  }

  /** Applies `set` ({field: value}) to a token's state: unknown fields are refused, values cleaned and capped. */
  applyState(kindId, state, set, max = {}) {
    const st = this.compiled.kinds[kindId]?.state ?? {};
    const next = { ...state };
    for (const [f, v] of Object.entries(set ?? {})) {
      if (!st[f]) throw new ScriptError(`A ${this.kinds[kindId]?.label ?? kindId} has no state "${f}"`);
      // Out-of-range numbers are clamped rather than refused: damage takes hit points to 0, healing stops at max.
      const s = st[f].spec;
      const n = typeof v === 'number' && (this.resolve(s).type === 'int' || this.resolve(s).type === 'number') ? clampNum(v, s, max[f]) : v;
      next[f] = this.cleanStateValue(s, n, max[f]);
    }
    return next;
  }

  /**
   * Replaces ref fields (ids of other entries) with those entries, three levels deep, for formulas that need them
   * (a character's spells, and the effect each spell puts on its target). `lookup(kind, id)` gives
   * {id, title, data} or null. Never store the result.
   */
  withRefs(kindId, value, lookup, depth = 3) {
    const walk = (spec, v) => {
      const s = this.resolve(spec);
      if (v == null) return v;
      if (s.type === 'ref') {
        const e = typeof v === 'string' ? lookup(s.kind, v) : null;
        if (!e) return null;
        const data = depth > 1 && this.kinds[s.kind] ? this.withRefs(s.kind, e.data, lookup, depth - 1) : e.data;
        return { ...data, id: e.id, title: e.title };
      }
      if (s.type === 'list' && Array.isArray(v)) return v.map((x) => walk(s.of, x));
      if (s.type === 'object' && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, s.fields[k] ? walk(s.fields[k], x) : x]));
      if (s.type === 'record' && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(s.of, x)]));
      return v;
    };
    const k = this.kind(kindId);
    return Object.fromEntries(Object.entries(value ?? {}).map(([f, v]) => [f, k.fields[f] ? walk(k.fields[f], v) : v]));
  }

  /**
   * The ref fields an `onPick` rule watches that `next` points at a different entry than `prev` does (a class picked
   * on a character's class row): [{rule, at (the path, list indexes as numbers), id}].
   */
  picksBetween(kindId, prev, next) {
    const out = [];
    (this.compiled.kinds[kindId]?.onPick ?? []).forEach((r, rule) => {
      const walk = (parts, a, b, at) => {
        if (!parts.length) { if (typeof b === 'string' && b && b !== a) out.push({ rule, at, id: b }); return; }
        const [h, ...rest] = parts;
        if (h === '*') { if (Array.isArray(b)) b.forEach((x, j) => walk(rest, Array.isArray(a) ? a[j] : undefined, x, [...at, j])); return; }
        walk(rest, a?.[h], b?.[h], [...at, h]);
      };
      walk(r.path, prev, next, []);
    });
    return out;
  }

  /**
   * Refs an `onPick` rule with `byName` watches that are empty while the field beside them names an entry (a class
   * row that says "Fighter" but links no Class entry): [{rule, at, kind, name}].
   */
  unlinkedByName(kindId, value) {
    const out = [];
    (this.compiled.kinds[kindId]?.onPick ?? []).forEach((r, rule) => {
      if (!r.byName) return;
      const walk = (parts, v, at, holder) => {
        if (!parts.length) { const name = holder?.[r.byName]; if (!v && typeof name === 'string' && name.trim()) out.push({ rule, at, kind: r.kind, name: name.trim() }); return; }
        const [h, ...rest] = parts;
        if (h === '*') { if (Array.isArray(v)) v.forEach((x, j) => walk(rest, x, [...at, j], x)); return; }
        if (v && typeof v === 'object') walk(rest, v[h], [...at, h], v);
      };
      walk(r.path, value, [], value);
    });
    return out;
  }

  /**
   * Fills in a sheet after an entry was picked in a ref field (see picksBetween): runs the rule's formula with
   * `picked` (that entry's data, with id and title), `row` (the object holding the ref) and `index` (its place in
   * the list), sets the fields it returns (`row` merges into the holder), then its `then` formula on the result.
   * `lookup(kind, id)` gives the entries refs name, as for withRefs. Returns the cleaned new value.
   */
  applyPick(kindId, value, pick, picked, lookup) {
    const r = this.compiled.kinds[kindId]?.onPick?.[pick.rule];
    if (!r?.formula) return value;
    const k = this.kind(kindId);
    const at = pick.at.slice(0, -1);
    const row = at.reduce((v, x) => v?.[x], value) ?? null;
    const index = [...at].reverse().find((x) => typeof x === 'number') ?? null;
    const setIn = (v, path, x) => {
      if (!path.length) return x;
      const [h, ...rest] = path;
      const copy = Array.isArray(v) ? [...v] : { ...v };
      copy[h] = setIn(v?.[h], rest, x);
      return copy;
    };
    const setFields = (v, out) => {
      let next = v;
      if (out && typeof out === 'object') {
        for (const [f, x] of Object.entries(out)) {
          if (f === 'row' && at.length) next = setIn(next, at, { ...(at.reduce((y, p) => y?.[p], next) ?? {}), ...x });
          else if (Object.hasOwn(k.fields, f)) next = { ...next, [f]: x };
        }
      }
      return next;
    };
    const scopeOf = (v) => this.entryScope(kindId, this.withRefs(kindId, v, lookup));
    let next = setFields(value, run(r.formula, scopeOf(value).child({ picked, row, index })));
    next = this.clean(kindId, next).value;
    if (r.then) next = this.clean(kindId, setFields(next, run(r.then, scopeOf(next)))).value;
    return next;
  }

  /**
   * After an edit from `prev` to `next`: each field a `follow` rule names that held its formula's value before the
   * edit takes the formula's new value (Max HP keeps up with the class levels and Constitution until it is typed in).
   * `lookup` resolves refs, as for withRefs. Returns the cleaned new value (or `next` when nothing follows).
   */
  followChanges(kindId, prev, next, lookup) {
    const rules = this.compiled.kinds[kindId]?.follow ?? [];
    if (!rules.length || !prev) return next;
    const at = (v, path) => path.reduce((x, p) => x?.[p], v);
    const setIn = (v, path, x) => (path.length ? { ...v, [path[0]]: setIn(v?.[path[0]], path.slice(1), x) } : x);
    const valueOf = (tree, v) => { try { return run(tree, this.entryScope(kindId, this.withRefs(kindId, v, lookup))); } catch { return undefined; } };
    let out = next;
    for (const r of rules) {
      const was = valueOf(r.tree, prev);
      if (was == null || at(prev, r.path) !== was || at(next, r.path) !== was) continue;
      const now = valueOf(r.tree, out);
      if (now != null && now !== was) out = setIn(out, r.path, now);
    }
    return out === next ? next : this.clean(kindId, out).value;
  }

  /**
   * A copy of an entry's value with every ref replaced by `fn(kind, value)` (null drops it). Catalogs name the
   * entries they refer to by title, and this turns those titles into entry ids.
   */
  mapRefs(kindId, value, fn) {
    const walk = (spec, v) => {
      const s = this.resolve(spec);
      if (v == null) return v;
      if (s.type === 'ref') return fn(s.kind, v);
      if (s.type === 'list' && Array.isArray(v)) return v.map((x) => walk(s.of, x));
      if (s.type === 'object' && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, s.fields[k] ? walk(s.fields[k], x) : x]));
      if (s.type === 'record' && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(s.of, x)]));
      return v;
    };
    const k = this.kind(kindId);
    return Object.fromEntries(Object.entries(value ?? {}).map(([f, v]) => [f, k.fields[f] ? walk(k.fields[f], v) : v]));
  }

  /**
   * A token as actions see it: its entry's fields and derived values, plus name, kind, live state, its token id
   * and the aura effects of other tokens it stands in.
   */
  actorRecord(kindId, value, { name = '', state = {}, max = {}, token = null, auras = [] } = {}) {
    const { values } = this.derive(kindId, value);
    return { ...value, ...values, kind: kindId, name, state, max, token, auras };
  }

  /** The state field a kind keeps its effects in (the one marked `effects: true`), or null. */
  effectsField(kindId) {
    return Object.entries(this.kinds[kindId]?.state ?? {}).find(([, s]) => s.effects)?.[0] ?? null;
  }

  /** The choices a choice param offers this actor: [{id, name}]. */
  actionOptions(actionId, param, actor) {
    const tree = this.compiled.actions[actionId]?.options[param];
    if (!tree) return [];
    let out;
    try { out = run(tree, this.globalScope().child({ actor })); } catch { return []; }
    return (Array.isArray(out) ? out : []).map((o) => (o && typeof o === 'object' ? { id: String(o.id ?? o.name), name: String(o.name ?? o.id) } : { id: String(o), name: String(o) }));
  }

  /**
   * Runs an action. Returns {text, rolls: [{label, dice, total, parts, mod}], changes: [{to: 'actor'|'target', set}]}.
   * Throws ScriptError with a message for the player when it cannot be done.
   */
  runAction(actionId, actor, target, params = {}, opts = {}) {
    const a = this.actions[actionId];
    const c = this.compiled.actions[actionId];
    if (!a || !c) throw new ScriptError(`Unknown action "${actionId}"`);
    if (!(a.kinds ?? []).includes(actor.kind)) throw new ScriptError(`A ${this.kinds[actor.kind]?.label ?? actor.kind} cannot ${a.label}`);
    if (a.target && !target) throw new ScriptError(`${a.label} needs a target`);
    const p = {};
    for (const [n, spec] of Object.entries(a.params ?? {})) {
      if (spec.type === 'choice') {
        const opts2 = this.actionOptions(actionId, n, actor);
        const v = params[n] ?? opts2[0]?.id;
        if (!opts2.some((o) => o.id === String(v))) throw new ScriptError(`Choose the ${(spec.label ?? n).toLowerCase()} first`);
        p[n] = String(v);
      } else {
        const errors = [];
        p[n] = params[n] === undefined ? this.defaultOf(spec) : this.cleanValue(spec, params[n], n, errors);
        if (errors.length) throw new ScriptError(errors[0].message);
      }
    }
    const out = run(c.tree, this.globalScope(opts).child({ ...p, actor, target: a.target ? target : null }));
    if (typeOf(out) !== 'record') throw new ScriptError(`Action "${actionId}" gave ${typeOf(out)}, not a result`);
    const rolls = (Array.isArray(out.rolls) ? out.rolls : []).filter((r) => r && typeOf(r.roll) === 'record' && typeof r.roll.total === 'number')
      .map((r) => ({ label: display(r.label ?? ''), dice: r.roll.dice, total: r.roll.total, parts: r.roll.parts, mod: r.roll.mod }));
    const changes = (Array.isArray(out.changes) ? out.changes : []).filter((x) => x && (x.to === 'actor' || x.to === 'target') && typeOf(x.set) === 'record')
      .map((x) => ({ to: x.to, set: x.set }));
    return { text: display(out.text ?? a.label), rolls, changes };
  }

  /** The rolls an entry of this kind can make: [[id, roll]]. */
  rollsFor(kindId) {
    return Object.entries(this.rolls).filter(([, r]) => (r.kinds ?? []).includes(kindId));
  }

  /** The dice a named roll makes for an entry of a kind (kindId null for a roll with no kinds): a Dice value. */
  rollDice(rollId, kindId, value, params = {}, opts = {}) {
    const r = this.rolls[rollId];
    if (!r) throw new Error(`Unknown roll "${rollId}"`);
    const rk = r.kinds ?? [];
    if (rk.length && !rk.includes(kindId)) throw new Error(`Roll "${rollId}" is not made by a ${kindId}`);
    const base = rk.length ? this.entryScope(kindId, value, opts) : this.globalScope(opts);
    const p = Object.fromEntries(Object.entries(r.params ?? {}).map(([n, spec]) => [n, params[n] ?? this.defaultOf(spec)]));
    const out = run(this.compiled.rolls[rollId], base.child(p));
    if (out instanceof Dice) return out;
    if (typeof out === 'number') return new Dice([], out);
    if (typeof out === 'string' && parseDice(out)) return parseDice(out);
    throw new ScriptError(`Roll "${rollId}" gave ${typeOf(out)}, not dice`);
  }

  /** Makes a named roll. {dice, total, parts}. */
  roll(rollId, kindId, value, params = {}, opts = {}) {
    return this.rollDice(rollId, kindId, value, params, opts).roll(opts.rng);
  }

  /** Runs a script in the Rule Set (and an entry's scope when kind and value are given). For the console. */
  evaluate(src, { kind = null, value = null, vars = {} } = {}) {
    const base = kind ? this.entryScope(kind, value ?? this.defaults(kind)) : this.globalScope();
    return run(parse(src), base.child(vars));
  }

  /** True when the Rule Set says how to import this outside format. */
  /** The quick dice buttons at the table: [{label, formula}]; plain dice when the Rule Set names none. */
  get dice() {
    const d = Array.isArray(this.json.dice) ? this.json.dice.filter((x) => x?.label && typeof x.formula === 'string') : [];
    return d.length ? d : ['1d4', '1d6', '1d8', '1d10', '1d12', '1d20', '1d100'].map((f) => ({ label: f, formula: f }));
  }

  /** The game clock: {roundSeconds, start} (seconds; a game starts at `start` on day 1). */
  get clock() {
    const c = this.json.clock ?? {};
    return { roundSeconds: Number.isInteger(c.roundSeconds) && c.roundSeconds > 0 ? c.roundSeconds : 6, start: Number.isInteger(c.start) && c.start >= 0 ? c.start : 8 * 3600 };
  }

  /**
   * How a token of this kind fights: {initiative: roll id or null, tiebreak: number, speed: feet or null}, worked
   * out from its entry. Null for kinds without `combat`.
   */
  combatOf(kindId, value) {
    const c = this.compiled.kinds[kindId]?.combat;
    if (!c) return null;
    const scope = this.entryScope(kindId, value);
    const num = (tree) => { if (!tree) return null; try { const v = run(tree, scope); return typeof v === 'number' && Number.isFinite(v) ? v : null; } catch { return null; } };
    return { initiative: c.initiative, tiebreak: num(c.tiebreak) ?? 0, speed: num(c.speed) };
  }

  /**
   * How a token of this kind sees, and the light it carries: {darkvision: feet, light: {bright, dim (feet), color}
   * or null}. Kinds without `vision` see nothing in the dark and carry no light.
   */
  visionOf(kindId, value) {
    const v = this.compiled.kinds[kindId]?.vision;
    const feet = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.min(1000, Math.max(0, n)) : 0);
    let scope = null;
    const at = (tree) => { try { return run(tree, scope ??= this.entryScope(kindId, value)); } catch { return null; } };
    const darkvision = v?.darkvision ? feet(at(v.darkvision)) : 0;
    let light = null;
    if (v?.light) {
      const bright = v.light.bright ? feet(at(v.light.bright)) : 0, dim = v.light.dim ? feet(at(v.light.dim)) : 0;
      const c = v.light.color ? at(v.light.color) : null;
      if (bright + dim > 0) light = { bright, dim, color: typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : null };
    }
    return { darkvision, light };
  }

  /** Whether entries of a kind can have an area on the map. */
  hasArea(kindId) { return !!this.compiled.kinds[kindId]?.area; }
  /** The area an entry covers: {shape, size, width} in feet, or null. */
  areaOf(kindId, value) {
    const tree = this.compiled.kinds[kindId]?.area;
    if (!tree) return null;
    try {
      const a = run(tree, this.entryScope(kindId, value));
      if (!a || typeof a !== 'object' || !AREA_SHAPES.includes(a.shape)) return null;
      const n = (v, d) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(1000, v) : d);
      return { shape: a.shape, size: n(a.size, 20), width: n(a.width, 5) };
    } catch { return null; }
  }

  canImport(format) { return (this.compiled.imports?.[format]?.length ?? 0) > 0; }

  /**
   * Maps one outside document onto an entry with the Rule Set's import rules. `helpers` gives the host functions
   * formulas may call: for foundry markdown(html) and image(path); for pdfForm entryNamed(kind, name), the id of the
   * Data Set entry of that kind with that name (or null). Returns null when no rule matches, else
   * {kind, value, problems}: the entry cleaned for its kind (fields that failed fall back to defaults) and a list
   * of what went wrong.
   */
  importDoc(format, from, doc, helpers = {}) {
    const rules = this.compiled.imports?.[format] ?? [];
    const native = (name, fn) => new Native(name, (args) => fn(...args));
    let vars;
    if (format === 'pdfForm') {
      // doc is the form's fields, [{name, value, page, rect}]; see pdf-form.js.
      const f = formHelpers(doc);
      vars = {
        doc: f.fields,
        field: native('field', (n) => f.field(n)),
        fieldsLike: native('fieldsLike', (p) => f.fieldsLike(p)),
        headingAbove: native('headingAbove', (x, hs) => f.headingAbove(x, hs)),
        intOf: native('intOf', (t) => formInt(t)),
        joinText: native('joinText', (xs) => joinText(xs)),
        sections: native('sections', (t) => sections(t)),
        outline: native('outline', (t) => outline(t)),
        entryNamed: native('entryNamed', (kind, name) => helpers.entryNamed?.(String(kind ?? ''), String(name ?? '')) ?? null),
      };
    } else {
      vars = {
        doc, system: doc?.system ?? doc?.data ?? {}, items: Array.isArray(doc?.items) ? doc.items : [],
        markdown: native('markdown', (h) => (helpers.markdown ? helpers.markdown(h) : String(h ?? ''))),
        image: native('image', (src) => helpers.image?.(src) ?? null),
      };
    }
    const scope = this.globalScope().child(vars);
    for (const r of rules) {
      if (r.from !== from) continue;
      try { if (r.when && !truthyVal(run(r.when, scope))) continue; } catch { continue; }
      const problems = [];
      const data = {};
      for (const [f, tree] of Object.entries(r.fields)) {
        try { data[f] = run(tree, scope); } catch (e) { problems.push(`${f}: ${e.message}`); }
      }
      const { value, errors } = this.clean(r.kind, this.fit(this.kind(r.kind).fields, data));
      for (const e of errors) problems.push(e.message);
      return { kind: r.kind, value, problems };
    }
    return null;
  }

  /** Shortens text and lists that are longer than their fields allow, so an import keeps what fits. */
  fit(fields, data) {
    const fitValue = (spec, v) => {
      const s = this.resolve(spec);
      if (v === null || v === undefined) return v;
      if (s.type === 'text' && typeof v === 'string' && s.max != null && v.length > s.max) return `${v.slice(0, s.max - 1)}…`;
      if (s.type === 'list' && Array.isArray(v)) return v.slice(0, s.max ?? v.length).map((x) => fitValue(s.of, x));
      if (s.type === 'object' && v && typeof v === 'object') return this.fit(s.fields, v);
      if (s.type === 'record' && v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fitValue(s.of, x)]));
      return v;
    };
    if (!data || typeof data !== 'object') return data;
    return Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fields[k] ? fitValue(fields[k], v) : v]));
  }

  /** The title of an entry (its kind's title field), or a fallback. */
  titleOf(kindId, value) {
    const k = this.kind(kindId);
    const t = k.title ? value?.[k.title] : null;
    return t ? String(t) : `Untitled ${k.label ?? kindId}`;
  }
}

const clampNum = (v, spec, max) => {
  let n = v;
  if (spec.min != null) n = Math.max(n, spec.min);
  if (spec.max != null) n = Math.min(n, spec.max);
  if (typeof max === 'number') n = Math.min(n, max);
  return spec.type === 'int' ? Math.round(n) : n;
};

const truthyVal = (v) => !(v === false || v === null || v === undefined || v === 0 || v === '');

export { display };
