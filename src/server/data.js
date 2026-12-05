// Rule Sets, Data Sets and modules on the server. Every Data Set entry is checked by its Rule Set before it is
// stored, and every module by the module format, so the browser is never trusted to have checked.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadRuleSet, RuleSetError } from '../rules/ruleset.js';
import { cleanModule, ModuleError } from '../shared/module-format.js';
import { HttpError } from './http.js';

const notFound = () => new HttpError(404, 'Not found.');

/** The Rule Sets bundled with the app: every src/rulesets/<id>/ruleset.json. */
export function bundledRuleSets(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(dir, d.name, 'ruleset.json')))
    .map((d) => JSON.parse(readFileSync(join(dir, d.name, 'ruleset.json'), 'utf8')));
}

/**
 * The catalogs bundled with each Rule Set: every src/rulesets/<id>/catalogs/<name>.json, a list of ready-made
 * entries (such as the SRD spells) a GM can add to the Data Set. Map of Rule Set id -> catalogs.
 */
export function bundledCatalogs(dir) {
  const out = new Map();
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const folder = join(dir, d.name, 'catalogs');
    if (!d.isDirectory() || !existsSync(join(dir, d.name, 'ruleset.json')) || !existsSync(folder)) continue;
    const { id } = JSON.parse(readFileSync(join(dir, d.name, 'ruleset.json'), 'utf8'));
    out.set(id, readdirSync(folder).filter((f) => f.endsWith('.json')).sort().map((f) => {
      const c = JSON.parse(readFileSync(join(folder, f), 'utf8'));
      return { id: basename(f, '.json'), name: String(c.name ?? f), description: String(c.description ?? ''), license: String(c.license ?? ''), entries: Array.isArray(c.entries) ? c.entries : [] };
    }));
  }
  return out;
}

export function createRuleSets({ db, bundled }) {
  const loaded = new Map(); // id -> {ruleSet, json, bundled}
  for (const json of bundled) loaded.set(json.id, { ruleSet: loadRuleSet(json), json, bundled: true });
  for (const row of db.q('SELECT json FROM rulesets').all()) {
    try {
      const json = JSON.parse(row.json);
      if (!loaded.has(json.id)) loaded.set(json.id, { ruleSet: loadRuleSet(json), json, bundled: false });
    } catch (e) { console.warn(`A stored Rule Set no longer loads: ${e.message}`); }
  }
  return {
    get(id) { const r = loaded.get(id); if (!r) throw new HttpError(404, `This server has no Rule Set "${id}".`); return r.ruleSet; },
    has: (id) => loaded.has(id),
    list: () => [...loaded.values()].map((r) => ({ json: r.json, bundled: r.bundled })),
    add(user, json) {
      let rs;
      try { rs = loadRuleSet(json); } catch (e) {
        throw new HttpError(400, 'The Rule Set did not load.', {}, { problems: e instanceof RuleSetError ? e.problems : [e.message] });
      }
      if (loaded.get(rs.id)?.bundled) throw new HttpError(409, `"${rs.id}" is a bundled Rule Set; give yours another id.`);
      db.q('INSERT INTO rulesets (id, json, added_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at')
        .run(rs.id, JSON.stringify(json), user.id, Date.now());
      loaded.set(rs.id, { ruleSet: rs, json, bundled: false });
      return rs.id;
    },
    remove(id) {
      const r = loaded.get(id);
      if (!r) throw notFound();
      if (r.bundled) throw new HttpError(409, 'A bundled Rule Set cannot be removed.');
      db.q('DELETE FROM rulesets WHERE id = ?').run(id);
      loaded.delete(id);
    },
  };
}

/**
 * Data Sets: GMs read and write every entry. Players read and write only their own entries, and only of kinds the
 * Rule Set marks `"players": true` (characters in 5e). Everyone may read entries of kinds marked `"shared": true`
 * (catalogs such as weapons and spells), so players can pick from them.
 */
export function createDataSets({ db, ruleSets, catalogs = new Map() }) {
  const row = (r) => r && { id: r.id, kind: r.kind, title: r.title, ownerId: r.ownerId, owner: r.owner, version: r.version, updatedAt: r.updatedAt, data: JSON.parse(r.data) };
  const COLS = 'e.id, e.kind, e.title, e.owner_id AS ownerId, u.username AS owner, e.version, e.updated_at AS updatedAt, e.data';
  const get = (rsId, id) => row(db.q(`SELECT ${COLS} FROM entries e LEFT JOIN accounts u ON u.id = e.owner_id WHERE e.ruleset_id = ? AND e.id = ?`).get(rsId, id));
  const sharedKind = (rsId, kind) => { try { return !!ruleSets.get(rsId).kinds[kind]?.shared; } catch { return false; } };
  const canSee = (user, e, rsId) => user.gm || e.ownerId === user.id || sharedKind(rsId, e.kind);
  const kindOf = (rs, kind) => {
    if (!rs.kinds[kind]) throw new HttpError(404, `The Rule Set has no kind "${kind}".`);
    return rs.kinds[kind];
  };
  const mayWrite = (user, rs, kind) => {
    if (!user.gm && !kindOf(rs, kind).players) throw new HttpError(403, `Only a GM can make or change ${(rs.kinds[kind].plural ?? kind).toLowerCase()}.`);
  };
  const checked = (rs, kind, data) => {
    const v = rs.validate(kind, data);
    if (!v.ok) throw new HttpError(400, v.errors[0].message, {}, { errors: v.errors });
    return v.value;
  };

  /** Titles as catalogs match them: any case, single spaces. */
  const titleKey = (t) => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const titlesByKind = (rsId) => {
    const out = new Map();
    for (const r of db.q('SELECT kind, title FROM entries WHERE ruleset_id = ?').all(rsId)) {
      if (!out.has(r.kind)) out.set(r.kind, new Set());
      out.get(r.kind).add(titleKey(r.title));
    }
    return out;
  };

  return {
    get,
    counts(user, rsId) {
      const rows = db.q('SELECT kind, owner_id AS ownerId FROM entries WHERE ruleset_id = ?').all(rsId);
      const out = {};
      for (const r of rows) if (canSee(user, r, rsId)) out[r.kind] = (out[r.kind] ?? 0) + 1;
      return out;
    },
    /** A kind's entries without their data, but with the fields the kind's `list` sorts and filters by. */
    list(user, rsId, kind) {
      const rs = ruleSets.get(rsId);
      const shown = [...new Set([...(rs.kinds[kind]?.list?.sort ?? []), ...(rs.kinds[kind]?.list?.filter ?? [])])];
      return db.q(`SELECT ${COLS} FROM entries e LEFT JOIN accounts u ON u.id = e.owner_id WHERE e.ruleset_id = ? AND e.kind = ? ORDER BY e.title COLLATE NOCASE`)
        .all(rsId, kind).map(row).filter((e) => canSee(user, e, rsId))
        .map(({ data, ...e }) => (shown.length ? { ...e, fields: Object.fromEntries(shown.map((f) => [f, data?.[f] ?? null])) } : e));
    },
    read(user, rsId, id) {
      const e = get(rsId, id);
      if (!e || !canSee(user, e, rsId)) throw notFound();
      return e;
    },
    /** An entry plus the entries its ref fields name (a character's weapons): {...entry, refs: {id: entry}}. */
    readWithRefs(user, rsId, id) {
      const e = this.read(user, rsId, id);
      const rs = ruleSets.get(rsId);
      const refs = {};
      rs.withRefs(e.kind, e.data, (kind, rid) => {
        const r = get(rsId, rid);
        if (r && (!kind || r.kind === kind)) refs[rid] = r;
        return r;
      });
      return { ...e, refs };
    },
    create(user, rsId, kind, data) {
      const rs = ruleSets.get(rsId);
      mayWrite(user, rs, kind);
      const value = checked(rs, kind, data);
      const id = randomUUID();
      const now = Date.now();
      db.q('INSERT INTO entries (id, ruleset_id, kind, owner_id, title, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .run(id, rsId, kind, user.id, rs.titleOf(kind, value), JSON.stringify(value), now, now);
      return get(rsId, id);
    },
    /**
     * Stores an entry an importer has already cleaned for its kind. Unlike create, the kind's checks need not
     * pass, so an import keeps what it could map and the GM fixes the rest in the Data Sets area.
     */
    importEntry(user, rsId, kind, value) {
      const rs = ruleSets.get(rsId);
      mayWrite(user, rs, kind);
      const { value: clean } = rs.clean(kind, value);
      const id = randomUUID();
      const now = Date.now();
      db.q('INSERT INTO entries (id, ruleset_id, kind, owner_id, title, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .run(id, rsId, kind, user.id, rs.titleOf(kind, clean), JSON.stringify(clean), now, now);
      return get(rsId, id);
    },
    update(user, rsId, id, data, version) {
      const rs = ruleSets.get(rsId);
      const e = get(rsId, id);
      if (!e || !canSee(user, e, rsId) || (!user.gm && e.ownerId !== user.id)) throw notFound();
      mayWrite(user, rs, e.kind);
      if (version != null && version !== e.version) throw new HttpError(409, 'Someone else changed this entry. Reload it first.', {}, { version: e.version });
      const value = checked(rs, e.kind, data);
      db.q('UPDATE entries SET data = ?, title = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(value), rs.titleOf(e.kind, value), Date.now(), id);
      return get(rsId, id);
    },
    /** The Rule Set's bundled catalogs, with how many of their entries the Data Set already has (by title). */
    catalogs(user, rsId) {
      const rs = ruleSets.get(rsId);
      if (!user.gm) return [];
      const have = titlesByKind(rsId);
      return (catalogs.get(rsId) ?? []).map((c) => {
        const counts = {}, present = {};
        for (const e of c.entries) {
          if (!rs.kinds[e?.kind]) continue;
          counts[e.kind] = (counts[e.kind] ?? 0) + 1;
          if (have.get(e.kind)?.has(titleKey(rs.titleOf(e.kind, e.data)))) present[e.kind] = (present[e.kind] ?? 0) + 1;
        }
        return { id: c.id, name: c.name, description: c.description, license: c.license, counts, present };
      });
    },
    /**
     * Adds a catalog's entries that the Data Set doesn't have yet (matched by kind and title), in the catalog's
     * order. A catalog names the entries its refs point at by title (a spell's effect), so those become ids here.
     * Entries already present are left as the GM may have changed them, unless `replace` is set: then they are
     * overwritten with the catalog's version (a reimport), keeping their ids so tokens and refs to them still work.
     */
    loadCatalog(user, rsId, catalogId, { replace = false } = {}) {
      const rs = ruleSets.get(rsId);
      if (!user.gm) throw new HttpError(403, 'Only a GM can add catalogs.');
      const c = (catalogs.get(rsId) ?? []).find((x) => x.id === catalogId);
      if (!c) throw notFound();
      const added = {}, kept = {}, replaced = {};
      let unlinked = 0;
      db.tx(() => {
        const have = new Map();
        for (const r of db.q('SELECT id, kind, title FROM entries WHERE ruleset_id = ?').all(rsId)) {
          if (!have.has(r.kind)) have.set(r.kind, new Map());
          if (!have.get(r.kind).has(titleKey(r.title))) have.get(r.kind).set(titleKey(r.title), r.id);
        }
        const now = Date.now();
        for (const e of c.entries) {
          if (!rs.kinds[e?.kind]) continue;
          const withIds = rs.mapRefs(e.kind, e.data, (kind, title) => {
            const id = have.get(kind)?.get(titleKey(title)) ?? null;
            if (!id) unlinked++;
            return id;
          });
          const { value } = rs.clean(e.kind, withIds);
          const title = rs.titleOf(e.kind, value);
          if (!have.has(e.kind)) have.set(e.kind, new Map());
          const old = have.get(e.kind).get(titleKey(title));
          if (old && replace) {
            db.q('UPDATE entries SET data = ?, title = ?, version = version + 1, updated_at = ? WHERE id = ?').run(JSON.stringify(value), title, now, old);
            replaced[e.kind] = (replaced[e.kind] ?? 0) + 1;
            continue;
          }
          if (old) { kept[e.kind] = (kept[e.kind] ?? 0) + 1; continue; }
          const id = randomUUID();
          db.q('INSERT INTO entries (id, ruleset_id, kind, owner_id, title, data, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)')
            .run(id, rsId, e.kind, user.id, title, JSON.stringify(value), now, now);
          have.get(e.kind).set(titleKey(title), id);
          added[e.kind] = (added[e.kind] ?? 0) + 1;
        }
      });
      return { added, kept, replaced, unlinked };
    },
    /** Gives an entry to another account (GMs only; the caller checks who may receive it). */
    setOwner(user, rsId, id, accountId) {
      const e = get(rsId, id);
      if (!e) throw notFound();
      if (!user.gm) throw new HttpError(403, 'Only a GM can give entries to Players.');
      db.q('UPDATE entries SET owner_id = ?, version = version + 1, updated_at = ? WHERE id = ?').run(accountId, Date.now(), id);
      return get(rsId, id);
    },
    remove(user, rsId, id) {
      const rs = ruleSets.get(rsId);
      const e = get(rsId, id);
      if (!e || !canSee(user, e, rsId) || (!user.gm && e.ownerId !== user.id)) throw notFound();
      mayWrite(user, rs, e.kind);
      db.q('DELETE FROM entries WHERE id = ?').run(id);
    },
  };
}

/** Modules: GMs only. */
export function createModules({ db, ruleSets }) {
  const gmOnly = (user) => { if (!user.gm) throw new HttpError(403, 'Only a GM can use the Module Editor.'); };
  const clean = (doc) => {
    try { return cleanModule(doc); } catch (e) { if (e instanceof ModuleError) throw new HttpError(400, e.message); throw e; }
  };
  const get = (id) => {
    const r = db.q('SELECT id, ruleset_id AS ruleSetId, name, version, updated_at AS updatedAt, data FROM modules WHERE id = ?').get(id);
    return r && { ...r, data: JSON.parse(r.data) };
  };
  return {
    get,
    list(user) {
      gmOnly(user);
      return db.q('SELECT id, ruleset_id AS ruleSetId, name, version, updated_at AS updatedAt FROM modules ORDER BY name COLLATE NOCASE').all();
    },
    read(user, id) {
      gmOnly(user);
      return get(id) ?? (() => { throw notFound(); })();
    },
    create(user, doc) {
      gmOnly(user);
      const d = clean(doc);
      ruleSets.get(d.manifest.ruleSet.id);
      const id = randomUUID();
      db.q('INSERT INTO modules (id, ruleset_id, name, owner_id, data, version, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?)')
        .run(id, d.manifest.ruleSet.id, d.manifest.name, user.id, JSON.stringify(d), Date.now());
      return get(id);
    },
    save(user, id, doc, version) {
      gmOnly(user);
      const m = get(id);
      if (!m) throw notFound();
      if (version != null && version !== m.version) throw new HttpError(409, 'This module was changed elsewhere. Reload it first.', {}, { version: m.version });
      const d = clean(doc);
      if (d.manifest.ruleSet.id !== m.ruleSetId) throw new HttpError(400, 'A module keeps the Rule Set it was made for.');
      db.q('UPDATE modules SET data = ?, name = ?, version = version + 1, updated_at = ? WHERE id = ?').run(JSON.stringify(d), d.manifest.name, Date.now(), id);
      return get(id);
    },
    remove(user, id) {
      gmOnly(user);
      if (!db.q('DELETE FROM modules WHERE id = ?').run(id).changes) throw notFound();
    },
  };
}
