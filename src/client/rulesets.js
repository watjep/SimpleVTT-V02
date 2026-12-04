// The Rule Sets the app knows: the server's (bundled ones plus any a GM added), or only the bundled ones when
// the server can't be reached.
import { loadRuleSet } from '../rules/ruleset.js';
import srd52 from '../rulesets/dnd5e-srd-5.2/ruleset.json';
import twinSixes from '../rulesets/twin-sixes/ruleset.json';
import { get, post, del } from './api.js';

const BUNDLED = [srd52, twinSixes];

function loadAll(list) {
  return list.map(({ json, bundled }) => {
    try { return { ruleSet: loadRuleSet(json), bundled, json }; } catch (e) {
      return { ruleSet: null, bundled, json, problems: e.problems ?? [e.message] };
    }
  });
}

/** Every Rule Set: [{ruleSet, bundled, json, problems?}]. */
export async function fetchRuleSets() {
  try { return loadAll((await get('/rulesets')).ruleSets); } catch { return loadAll(BUNDLED.map((json) => ({ json, bundled: true }))); }
}

export const bundledRuleSets = () => loadAll(BUNDLED.map((json) => ({ json, bundled: true })));

/** Stores a Rule Set file on the server (GMs). Returns {ok, problems}. */
export async function addRuleSet(text) {
  let json;
  try { json = JSON.parse(text); } catch (e) { return { ok: false, problems: [`Not JSON: ${e.message}`] }; }
  try { loadRuleSet(json); } catch (e) { return { ok: false, problems: e.problems ?? [e.message] }; }
  try { await post('/rulesets', json); return { ok: true, problems: [] }; } catch (e) {
    return { ok: false, problems: e.body?.problems ?? [e.message] };
  }
}

export const removeRuleSet = (id) => del(`/rulesets/${encodeURIComponent(id)}`);
