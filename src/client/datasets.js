// Data Set entries, kept in this browser for now. Data Sets will live on the server (one shared set per
// server); this store has the same shape so the screens don't change when it moves: entries by Rule Set and kind.
const STORE = 'simplevtt.datasets.v1';

function read() {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '{}'); } catch { return {}; }
}
function write(all) { localStorage.setItem(STORE, JSON.stringify(all)); }

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Entries of a kind: [{id, data, updated}], newest first. */
export function listEntries(ruleSetId, kind) {
  return [...(read()[ruleSetId]?.[kind] ?? [])].sort((a, b) => b.updated - a.updated);
}

export function countEntries(ruleSetId) {
  return Object.fromEntries(Object.entries(read()[ruleSetId] ?? {}).map(([k, v]) => [k, v.length]));
}

/** Saves an entry (new when id is null). Returns its id. */
export function saveEntry(ruleSetId, kind, id, data) {
  const all = read();
  const list = ((all[ruleSetId] ??= {})[kind] ??= []);
  const eid = id ?? newId();
  const row = { id: eid, data, updated: Date.now() };
  const i = list.findIndex((e) => e.id === eid);
  if (i >= 0) list[i] = row; else list.push(row);
  write(all);
  return eid;
}

export function deleteEntry(ruleSetId, kind, id) {
  const all = read();
  const list = all[ruleSetId]?.[kind];
  if (!list) return;
  all[ruleSetId][kind] = list.filter((e) => e.id !== id);
  write(all);
}
