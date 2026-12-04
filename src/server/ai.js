// AI import on the server: the one place that talks to Claude. It is off unless the server's environment has
// ANTHROPIC_API_KEY. The key is read only from the environment and never stored, sent to a browser or logged.
//
// Spending is in whole micro-dollars (millionths of a dollar), always rounded up. Before a call the server sets
// aside the most it can cost; the call is refused if that would pass the GM's confirmed maximum or the server's
// monthly limit (VTT_AI_MONTHLY_USD, $10 by default, months in UTC). After the call the amount set aside is
// replaced by the cost of the usage Anthropic reports; if that is unknown (a lost connection, a restart) the
// whole amount counts as spent.
//
// Claude gets no tools and must answer in a fixed JSON format; shared/text-import.js and shared/map-read.js check
// every answer. Two kinds of call: sorting a document's text, and reading the grids and labels of chosen maps.
import { answerSchema, creatureKinds, prompt, SYSTEM } from '../shared/text-import.js';
import { MAP_SYSTEM, mapSchema, mapContent, mapInputTokens, mapMaxOutput, checkMapSizes } from '../shared/map-read.js';
import { HttpError } from './http.js';

export const MODEL = 'claude-opus-5-5';
const EFFORT = 'high';
/** US dollars per million tokens (= micro-dollars per token) for MODEL. Checked 2026-12-04. */
export const PRICES = { input: 4, cacheWrite5m: 5, cacheRead: 0.2, output: 20 };
/** A workspace kept to the US costs 10% more; the app can't tell beforehand, so it always allows for it. */
const US_ONLY_PERCENT = 110;
const micros = (base, percent = 100) => Math.ceil((base * percent) / 100);
export const MAX_OUTPUT = 64_000;
/** Characters per token, low on purpose so estimates err on the high side (nothing may be sent to count). */
const CHARS_PER_TOKEN = 3;

/** The most a call can cost: all its input at the highest input price, plus its whole output limit. */
export const maxCost = (inputTokens, maxOutput) => micros(inputTokens * PRICES.cacheWrite5m + maxOutput * PRICES.output, US_ONLY_PERCENT);
/** A call's cost from its reported usage, or null when the usage isn't all there. */
export function costOf(u) {
  if (!u || ![u.input_tokens, u.output_tokens].every((v) => Number.isInteger(v) && v >= 0)) return null;
  const base = u.input_tokens * PRICES.input + (u.cache_creation_input_tokens ?? 0) * PRICES.cacheWrite5m
    + (u.cache_read_input_tokens ?? 0) * PRICES.cacheRead + u.output_tokens * PRICES.output;
  return micros(base, u.inference_geo === 'global' ? 100 : US_ONLY_PERCENT);
}

const MESSAGES = {
  setup: "The server's AI setup isn't working. Ask whoever runs the server to check its API key and billing.",
  refused: 'Claude declined to read this document. You can still import it without AI.',
  'cut-short': "Claude's answer was cut short, so it can't be used. Import a smaller part, or import without AI.",
  format: "Claude's answer wasn't in the set format, so it can't be used. You can import without AI.",
  busy: 'Claude is busy. Try again in a few minutes.',
  cancelled: 'The AI import was cancelled. Work already done may still be charged.',
  failed: "The connection to Claude failed, so its answer can't be used.",
};
const fail = (code, status = 502) => new HttpError(status, MESSAGES[code], {}, { code });

/**
 * @param {object} o
 * @param {object} o.db
 * @param {string} [o.apiKey]
 * @param {string} [o.monthlyUsd]
 * @param {(e: any) => void} [o.log]
 * @param {(req: object, signal: AbortSignal) => Promise<object>} [o.send] sends one Messages request and
 *   returns the final message; tests pass their own, so nothing goes to Anthropic
 */
export function createAi({ db, apiKey = process.env.ANTHROPIC_API_KEY, monthlyUsd = process.env.VTT_AI_MONTHLY_USD, log = console.error, send = null }) {
  db.raw.exec(`CREATE TABLE IF NOT EXISTS ai_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL, month TEXT NOT NULL,
    reserved INTEGER NOT NULL, spent INTEGER, created_at INTEGER NOT NULL)`);
  // Calls the server was making when it stopped count in full.
  db.q('UPDATE ai_calls SET spent = reserved WHERE spent IS NULL').run();

  let limit = 10_000_000;
  let off = null;
  if (monthlyUsd != null && monthlyUsd !== '') {
    const n = Number(monthlyUsd);
    if (!Number.isFinite(n) || n < 0) { off = 'its monthly limit (VTT_AI_MONTHLY_USD) is not a number'; } else limit = Math.round(n * 1e6);
  }
  if (!apiKey && !send) off ??= 'there is no ANTHROPIC_API_KEY';
  if (off && (apiKey || send)) log(`AI import is off: ${off}.`);
  const on = !off;

  const month = () => new Date().toISOString().slice(0, 7);
  const used = () => db.q('SELECT COALESCE(SUM(COALESCE(spent, reserved)), 0) AS n FROM ai_calls WHERE month = ?').get(month()).n;
  const running = new Set();

  let client = null;
  async function sendToClaude(req, signal) {
    if (send) return send(req, signal);
    if (!client) {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      // No retries: each try is a call the GM pays for, and the confirmed maximum covers one.
      client = new Anthropic({ apiKey, maxRetries: 0, timeout: 20 * 60 * 1000 });
    }
    try {
      return await client.messages.stream(req, { signal }).finalMessage();
    } catch (e) {
      if (signal.aborted) throw fail('cancelled', 499);
      const s = e?.status;
      if (s === 401 || s === 403) throw fail('setup');
      if (s === 429 || s === 529) throw fail('busy', 503);
      if (s === 400 || s === 413) throw fail('setup');
      throw fail('failed');
    }
  }

  const request = (system, content, schema, maxOutput) => ({
    model: MODEL,
    max_tokens: maxOutput,
    thinking: { type: 'adaptive' },
    output_config: { effort: EFFORT, format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content }],
  });

  /** What one import of these blocks would ask: the request, and its estimated and greatest cost. */
  function plan(blocks, rs) {
    const user = prompt(blocks, rs);
    const inputTokens = Math.ceil((SYSTEM.length + user.length + 2000) / CHARS_PER_TOKEN);
    const maxOutput = Math.min(MAX_OUTPUT, 8000 + blocks.length * 60);
    const req = request(SYSTEM, user, answerSchema(creatureKinds(rs)), maxOutput);
    // Expected: all the input, and an answer of about 40 tokens a block plus thinking.
    const estimate = micros(inputTokens * PRICES.input + Math.min(maxOutput, 6000 + blocks.length * 40) * PRICES.output, US_ONLY_PERCENT);
    return { req, inputTokens, estimate, max: maxCost(inputTokens, maxOutput) };
  }

  /** The same for reading maps: maps [{name, width, height, media?, data?}] as they would be sent. */
  function mapPlan(maps, titles) {
    const problem = checkMapSizes(maps);
    if (problem) throw new HttpError(400, problem);
    const inputTokens = mapInputTokens(maps, titles);
    const maxOutput = mapMaxOutput(maps.length);
    const req = maps.every((m) => m.data) ? request(MAP_SYSTEM, mapContent(maps, titles), mapSchema(), maxOutput) : null;
    const estimate = micros(inputTokens * PRICES.input + Math.min(maxOutput, 3000 + maps.length * 1500) * PRICES.output, US_ONLY_PERCENT);
    return { req, inputTokens, estimate, max: maxCost(inputTokens, maxOutput) };
  }

  /** Makes one planned call: sets its greatest cost aside, sends it and returns the parsed answer and cost. */
  async function call(user, p, confirmed, signal) {
    if (running.has(user.id)) throw new HttpError(409, 'You already have an AI import running. Finish or cancel it first.');
    if (!(p.max <= confirmed)) throw new HttpError(409, 'This import could cost more than you confirmed.', {}, { code: 'over', max: p.max });
    // Set the most it can cost aside, all at once, so two imports can't both pass the limit.
    const id = db.tx(() => {
      if (used() + p.max > limit) return null;
      return Number(db.q('INSERT INTO ai_calls (account_id, month, reserved, created_at) VALUES (?, ?, ?, ?)').run(user.id, month(), p.max, Date.now()).lastInsertRowid);
    });
    if (id == null) throw new HttpError(429, "This server's monthly AI limit has been reached, or this import would pass it.", {}, { code: 'limit' });
    running.add(user.id);
    let cost = null;
    try {
      if (signal?.aborted) throw fail('cancelled', 499);
      const msg = await sendToClaude(p.req, signal ?? new AbortController().signal);
      cost = costOf(msg?.usage);
      if (msg?.stop_reason === 'refusal') throw fail('refused', 422);
      if (msg?.stop_reason === 'max_tokens') throw fail('cut-short', 422);
      const text = (msg?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      let answer;
      try { answer = JSON.parse(text); } catch { throw fail('format', 422); }
      if (!answer || typeof answer !== 'object') throw fail('format', 422);
      return { answer, cost: cost ?? p.max };
    } finally {
      running.delete(user.id);
      db.q('UPDATE ai_calls SET spent = ? WHERE id = ?').run(cost ?? p.max, id);
      if (cost != null && cost > p.max) log('An AI call cost more than its set-aside amount.');
    }
  }
  const allowed = (user) => { if (!on || !user.gm) throw new HttpError(403, 'AI import is not available.'); };

  return {
    /** For the browser: whether AI import is offered, and how much of this month's limit is left. */
    status: (user) => ({ on: on && !!user?.gm, left: on ? Math.max(0, limit - used()) : 0, model: MODEL }),

    /** The estimate the GM confirms. Nothing is sent. */
    estimate(user, blocks, rs) {
      allowed(user);
      const p = plan(blocks, rs);
      return { chars: blocks.reduce((n, b) => n + b.text.length, 0), blocks: blocks.length, inputTokens: p.inputTokens, estimate: p.estimate, max: p.max, left: Math.max(0, limit - used()) };
    },

    /**
     * Sends the import to Claude and returns its parsed answer and cost. confirmed: the most the GM agreed to
     * spend, in micro-dollars.
     */
    async run(user, blocks, rs, confirmed, signal) {
      allowed(user);
      return call(user, plan(blocks, rs), confirmed, signal);
    },

    /** The estimate for reading maps of these sizes [{name, width, height}]. Nothing is sent. */
    estimateMaps(user, maps, titles) {
      allowed(user);
      const p = mapPlan(maps, titles);
      return { maps: maps.length, inputTokens: p.inputTokens, estimate: p.estimate, max: p.max, left: Math.max(0, limit - used()) };
    },

    /** Sends the map pictures [{name, width, height, media, data}] to Claude; returns its parsed answer and cost. */
    async runMaps(user, maps, titles, confirmed, signal) {
      allowed(user);
      return call(user, mapPlan(maps, titles), confirmed, signal);
    },
  };
}
