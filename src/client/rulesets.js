// The Rule Sets the app knows: the bundled ones, plus any the user loaded from a file (kept in this browser
// until the server stores them).
import { loadRuleSet, RuleSetError } from '../rules/ruleset.js';
import srd52 from '../rulesets/dnd5e-srd-5.2/ruleset.json';

const BUNDLED = [srd52];
const STORE = 'simplevtt.rulesets.v1';

function stored() {
  try { return JSON.parse(localStorage.getItem(STORE) ?? '[]'); } catch { return []; }
}

/** Every Rule Set: [{ruleSet, bundled, problems}]. A stored one that no longer loads keeps its problems. */
export function allRuleSets() {
  const out = [];
  for (const json of BUNDLED) out.push({ ruleSet: loadRuleSet(json), bundled: true, json });
  for (const json of stored()) {
    if (out.some((x) => x.json.id === json.id)) continue;
    try { out.push({ ruleSet: loadRuleSet(json), bundled: false, json }); } catch (e) {
      out.push({ ruleSet: null, bundled: false, json, problems: e.problems ?? [e.message] });
    }
  }
  return out;
}

/** Checks a Rule Set file's text and stores it. Returns {ok, problems}. */
export function addRuleSet(text) {
  let json;
  try { json = JSON.parse(text); } catch (e) { return { ok: false, problems: [`Not JSON: ${e.message}`] }; }
  try { loadRuleSet(json); } catch (e) {
    return { ok: false, problems: e instanceof RuleSetError ? e.problems : [e.message] };
  }
  if (BUNDLED.some((b) => b.id === json.id)) return { ok: false, problems: [`"${json.id}" is a bundled Rule Set; give yours another id.`] };
  localStorage.setItem(STORE, JSON.stringify([...stored().filter((x) => x.id !== json.id), json]));
  return { ok: true, problems: [] };
}

export function removeRuleSet(id) {
  localStorage.setItem(STORE, JSON.stringify(stored().filter((x) => x.id !== id)));
}
