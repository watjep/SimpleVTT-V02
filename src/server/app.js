// The SimpleVTT V02 server: accounts and games, the asset library, Rule Sets, Data Sets, modules, and each
// game's live table over a WebSocket. No dependencies beyond Node 22.13+.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, isUnique } from './db.js';
import { HttpError, readJson, send, parseCookies, sameOrigin, serveFile } from './http.js';
import { acceptUpgrade } from './ws.js';
import { hashPassword, checkPasswordOrDummy, newSessionToken, hashToken } from './auth.js';
import { createLibrary } from './assets.js';
import { bundledRuleSets, bundledCatalogs, createRuleSets, createDataSets, createModules } from './data.js';
import { createTables } from './table.js';
import { importFoundry } from './foundry/import.js';
import { writeCapped } from './assets.js';
import { rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createAi } from './ai.js';
import { fetchRemote } from './fetch-remote.js';
import { checkBlocks, checkAnswer, pageText, LIMITS as TEXT_LIMITS } from '../shared/text-import.js';
import { newId, MODULE_FORMAT, cleanModule, ModuleError } from '../shared/module-format.js';
import { checkMapAnswer, MAX_MAPS } from '../shared/map-read.js';
import { sniffBinary, LIMITS as FILE_LIMITS } from './sniff.js';

const SRC = join(fileURLToPath(import.meta.url), '..', '..');
const COOKIE = 'vtt_session';
const COOKIE_MAX_AGE = 400 * 24 * 60 * 60;
const MAX_RULESET = 4 * 1024 * 1024;
const MAX_MODULE = 4 * 1024 * 1024;
const MAX_ENTRY = 512 * 1024;
const MAX_IMPORT = 2 * 1024 * 1024 * 1024;
const MAX_TEXT_IMPORT = 6 * 1024 * 1024;
const MAX_WEBPAGE = 5 * 1024 * 1024;
/** A picture a webpage links to; the Asset Library takes no more anyway. */
const MAX_PICTURE = FILE_LIMITS.binary;
/** Map pictures sent to Claude: each at most 5 MB (the API's limit), base64 in a JSON body. */
const MAX_MAP_PICTURE = 5 * 1024 * 1024;
const MAX_MAP_READ = Math.ceil((MAX_MAPS * MAX_MAP_PICTURE * 4) / 3) + 1024 * 1024;
const STATIC_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

const isHttps = (req) => !!req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https';
const cookie = (req, token, maxAge = COOKIE_MAX_AGE) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
const cleanUser = (v) => String(v ?? '').trim();

/**
 * @param {object} o
 * @param {string} o.dbPath SQLite file (':memory:' in tests)
 * @param {string} o.assetDir where asset files are kept
 * @param {string} [o.staticDir] the built browser app to serve (src/dist); none in development, where Vite serves it
 */
export function createApp({ dbPath, assetDir, staticDir = null, log = console.error, ai: aiOptions = {} }) {
  const db = openDb(dbPath);
  const library = createLibrary({ db, assetDir });
  const ruleSets = createRuleSets({ db, bundled: bundledRuleSets(join(SRC, 'rulesets')) });
  const dataSets = createDataSets({ db, ruleSets, catalogs: bundledCatalogs(join(SRC, 'rulesets')) });
  const modules = createModules({ db, ruleSets });
  const tables = createTables({ db, ruleSets, dataSets, modules, log });
  const ai = createAi({ db, log, ...aiOptions });
  const { q } = db;

  // ---- Who is asking -------------------------------------------------------------------------------
  function accountOf(req) {
    const token = parseCookies(req)[COOKIE];
    if (!token) return null;
    return q('SELECT a.id, a.username FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.token_hash = ?').get(hashToken(token)) ?? null;
  }
  /** A GM of any game has GM rights in the server-wide areas (Assets, Data Sets, Module Editor). */
  const isGm = (id) => !!q("SELECT 1 FROM memberships WHERE account_id = ? AND role = 'gm' LIMIT 1").get(id);
  const userOf = (a) => ({ id: a.id, name: a.username, gm: isGm(a.id) });
  const memberOf = (account, gameId) => {
    const m = q('SELECT role FROM memberships WHERE account_id = ? AND game_id = ?').get(account.id, gameId);
    return m ? { accountId: account.id, username: account.username, gameId, role: m.role } : null;
  };

  function startSession(req, res, accountId) {
    const token = newSessionToken();
    q('INSERT INTO sessions (token_hash, account_id, created_at) VALUES (?, ?, ?)').run(hashToken(token), accountId, Date.now());
    return { 'Set-Cookie': cookie(req, token) };
  }

  /** The accounts in the games `user` runs as GM (themselves included): [{id, name, games}]. */
  const playersOf = (user) => {
    const rows = q(`SELECT a.id, a.username AS name, g.room FROM memberships gm JOIN memberships m ON m.game_id = gm.game_id
      JOIN accounts a ON a.id = m.account_id JOIN games g ON g.id = m.game_id
      WHERE gm.account_id = ? AND gm.role = 'gm' ORDER BY a.username COLLATE NOCASE`).all(user.id);
    const out = new Map([[user.id, { id: user.id, name: user.name, games: [] }]]);
    for (const r of rows) { if (!out.has(r.id)) out.set(r.id, { id: r.id, name: r.name, games: [] }); out.get(r.id).games.push(r.room); }
    return [...out.values()].map((x) => ({ ...x, games: [...new Set(x.games)] }));
  };

  const games = (account) => q(`SELECT g.id, g.room, g.ruleset_id AS ruleSetId, m.role FROM memberships m JOIN games g ON g.id = m.game_id
    WHERE m.account_id = ? ORDER BY g.room COLLATE NOCASE`).all(account.id);

  /**
   * Makes a module from imported text in one go: its Data Set entries (from stat blocks), then its story pages,
   * whose text is copied from the blocks. b: {name, pages: [{title, blocks: [i], creatures: [{name, count, entry}]}],
   * entries: [{key, kind, data}]}; a creature's entry is a key of b.entries or the id of an existing entry.
   */
  function createTextModule(user, rs, blocks, b) {
    const pages = Array.isArray(b.pages) ? b.pages.slice(0, TEXT_LIMITS.pages) : [];
    if (!pages.length) throw new HttpError(400, 'There are no pages to create.');
    const name = cleanUser(b.name).slice(0, 120);
    if (!name) throw new HttpError(400, 'The module needs a name.');
    const used = new Set();
    for (const pg of pages) {
      if (!cleanUser(pg?.title)) throw new HttpError(400, 'Every page needs a name.');
      for (const i of pg.blocks ?? []) {
        if (!Number.isInteger(i) || i < 0 || i >= blocks.length) throw new HttpError(400, 'A page names text that is not in the import.');
        if (used.has(i)) throw new HttpError(400, 'A block of text is on two pages.');
        used.add(i);
      }
    }
    const warnings = [];
    const made = new Map();
    for (const e of (Array.isArray(b.entries) ? b.entries : []).slice(0, 500)) {
      try { made.set(String(e.key), dataSets.importEntry(user, rs.id, String(e.kind), e.data)); } catch (err) { warnings.push(`${e?.data?.name ?? 'A stat block'} was not imported: ${err.message}`); }
    }
    const entryTitle = (ref) => made.get(String(ref))?.title ?? (typeof ref === 'string' ? dataSets.read(user, rs.id, ref)?.title : null);
    const story = pages.map((pg) => {
      let text = pageText(blocks, pg.blocks ?? []);
      const who = (pg.creatures ?? []).filter((c) => c && cleanUser(c.name)).map((c) => {
        const stats = c.entry != null ? (() => { try { return entryTitle(c.entry); } catch { return null; } })() : null;
        const n = Number.isInteger(c.count) && c.count > 0 ? `${c.count} × ` : '';
        return `- ${n}${cleanUser(c.name)}${cleanUser(c.state) && c.state !== 'there' ? ` (${cleanUser(c.state)})` : ''}${stats ? ` — Data Set: ${stats}` : ' — no stats'}`;
      });
      if (who.length) text += `\n\n### Creatures (listed by the import)\n\n${who.join('\n')}`;
      return { id: newId(), title: cleanUser(pg.title).slice(0, 120), text: text.slice(0, 50000) };
    });
    // Maps: pictures the browser stored in the Asset Library, with hot spots that open pages and hidden tokens.
    const maps = (Array.isArray(b.maps) ? b.maps : []).slice(0, 100).map((x) => {
      const pageId = (i) => (Number.isInteger(i) && i >= 0 && i < story.length ? story[i].id : null);
      const entryOf = (ref) => {
        if (ref == null) return null;
        const e = made.get(String(ref)) ?? (() => { try { return dataSets.read(user, rs.id, String(ref)); } catch { return null; } })();
        return e ? { kind: e.kind, id: String(e.id) } : null;
      };
      for (const a of [x?.player, x?.gm]) if (a != null) library.assets.check(user, a);
      return {
        id: newId(), name: cleanUser(x?.name).slice(0, 120) || 'Map', player: x?.player ?? null, gm: x?.gm ?? null,
        grid: x?.grid ?? {}, dark: false, walls: [], lights: [],
        hotspots: (Array.isArray(x?.spots) ? x.spots : []).map((h) => ({ id: newId(), x: h?.x, y: h?.y, w: h?.w ?? 1, h: h?.h ?? 1, title: cleanUser(h?.title).slice(0, 120), text: '', story: pageId(h?.page), players: false })),
        tokens: (Array.isArray(x?.tokens) ? x.tokens : []).map((t) => ({ id: newId(), name: cleanUser(t?.name).slice(0, 80), entry: entryOf(t?.entry), x: t?.x, y: t?.y, size: 1, hidden: true })),
      };
    });
    let doc = { manifest: { format: MODULE_FORMAT, name, version: '0.1.0', author: user.name ?? '', ruleSet: { id: rs.id, version: rs.json.version ?? '' } }, maps, story };
    try { doc = cleanModule(doc); } catch (e) { if (e instanceof ModuleError) throw new HttpError(400, e.message); throw e; }
    const m = modules.create(user, doc);
    return { module: { id: m.id, name: m.name }, counts: { story: story.length, entries: made.size, maps: maps.length, hotspots: maps.reduce((n, x) => n + x.hotspots.length, 0), tokens: maps.reduce((n, x) => n + x.tokens.length, 0) }, warnings };
  }

  // ---- Routes ---------------------------------------------------------------------------------------
  async function api(req, res, url) {
    const route = `${req.method} ${url.pathname}`;
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) throw new HttpError(403, 'Cross-site request refused.');

    if (route === 'POST /api/register' || route === 'POST /api/login') {
      const { username, password } = await readJson(req);
      const name = cleanUser(username);
      if (route === 'POST /api/register') {
        if (!/^[A-Za-z0-9 _.-]{2,24}$/.test(name)) throw new HttpError(400, 'A username is 2 to 24 letters, digits, spaces, dots, dashes or underscores.');
        if (String(password ?? '').length < 8) throw new HttpError(400, 'A password needs at least 8 characters.');
        let id;
        try { id = Number(q('INSERT INTO accounts (username, password_hash, created_at) VALUES (?, ?, ?)').run(name, hashPassword(String(password)), Date.now()).lastInsertRowid); } catch (e) {
          if (isUnique(e)) throw new HttpError(409, 'That username is taken.');
          throw e;
        }
        return send(res, 201, { user: userOf({ id, username: name }) }, startSession(req, res, id));
      }
      const a = q('SELECT id, username, password_hash AS hash FROM accounts WHERE username = ?').get(name);
      if (!checkPasswordOrDummy(String(password ?? ''), a?.hash)) throw new HttpError(401, 'Wrong username or password.');
      return send(res, 200, { user: userOf(a) }, startSession(req, res, a.id));
    }
    if (route === 'POST /api/logout') {
      const token = parseCookies(req)[COOKIE];
      if (token) q('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
      return send(res, 204, undefined, { 'Set-Cookie': cookie(req, '', 0) });
    }

    // Rule Sets can be read without an account: the Rule Sets area works offline too.
    if (route === 'GET /api/rulesets') return send(res, 200, { ruleSets: ruleSets.list() });

    const account = accountOf(req);
    if (route === 'GET /api/me') return send(res, 200, { user: account ? userOf(account) : null, games: account ? games(account) : [] });
    if (!account) throw new HttpError(401, 'Sign in first.');
    const user = userOf(account);
    const p = url.pathname.split('/').slice(2).map(decodeURIComponent); // after /api/
    const qs = (k) => url.searchParams.get(k);

    // Games
    if (route === 'POST /api/games') {
      const { room, password, ruleSetId } = await readJson(req);
      const name = cleanUser(room);
      if (!/^[A-Za-z0-9 _.-]{2,40}$/.test(name)) throw new HttpError(400, 'A game name is 2 to 40 letters, digits, spaces, dots, dashes or underscores.');
      if (String(password ?? '').length < 4) throw new HttpError(400, 'A join password needs at least 4 characters.');
      ruleSets.get(String(ruleSetId));
      const id = db.tx(() => {
        let gid;
        try { gid = Number(q('INSERT INTO games (room, join_hash, ruleset_id, created_by, created_at) VALUES (?, ?, ?, ?, ?)').run(name, hashPassword(String(password)), String(ruleSetId), account.id, Date.now()).lastInsertRowid); } catch (e) {
          if (isUnique(e)) throw new HttpError(409, 'A game with that name exists. Join it, or pick another name.');
          throw e;
        }
        q("INSERT INTO memberships (account_id, game_id, role) VALUES (?, ?, 'gm')").run(account.id, gid);
        return gid;
      });
      return send(res, 201, { id, games: games(account) });
    }
    if (route === 'POST /api/games/join') {
      const { room, password } = await readJson(req);
      const g = q('SELECT id, join_hash AS hash FROM games WHERE room = ?').get(cleanUser(room));
      if (!checkPasswordOrDummy(String(password ?? ''), g?.hash)) throw new HttpError(401, 'Wrong game name or password.');
      q("INSERT OR IGNORE INTO memberships (account_id, game_id, role) VALUES (?, ?, 'player')").run(account.id, g.id);
      return send(res, 200, { id: g.id, games: games(account) });
    }
    if (req.method === 'GET' && p[0] === 'games' && p[2] === 'map' && p.length === 4) {
      const member = memberOf(account, Number(p[1]));
      const id = member && tables.mapImage(member, p[3]);
      if (!id) throw new HttpError(404, 'Not found.');
      return serveFile(req, res, await library.assets.openFile(id, req.headers.range));
    }
    // A file the GM shared as a handout: every member of the game may load it, whatever folder it is in.
    if (req.method === 'GET' && p[0] === 'games' && p[2] === 'handout' && p.length === 4) {
      const member = memberOf(account, Number(p[1]));
      const id = member && tables.handoutFile(member, p[3]);
      if (!id) throw new HttpError(404, 'Not found.');
      return serveFile(req, res, await library.assets.openFile(id, req.headers.range));
    }

    // A sound the GM is playing at the table: every member of the game may load it while it plays.
    if (req.method === 'GET' && p[0] === 'games' && p[2] === 'sound' && p.length === 4) {
      const member = memberOf(account, Number(p[1]));
      const id = member && tables.soundFile(member, p[3]);
      if (!id) throw new HttpError(404, 'Not found.');
      return serveFile(req, res, await library.assets.openFile(id, req.headers.range));
    }

    // Asset library
    if (route === 'GET /api/library/tree') return send(res, 200, library.tree(user));
    if (route === 'GET /api/library/assets') return send(res, 200, { assets: library.list(user, qs('folder')) });
    if (route === 'GET /api/library/all') return send(res, 200, { assets: library.all(user, qs('kind')) });
    if (route === 'POST /api/library/folders') {
      const { parent, name } = await readJson(req);
      return send(res, 201, { id: library.folders.create(user, parent, name) });
    }
    const libAction = {
      'POST /api/library/folders/rename': (b) => library.folders.rename(user, b.id, b.name),
      'POST /api/library/folders/players': (b) => library.folders.mark(user, b.id, b.players),
      'POST /api/library/folders/delete': (b) => library.folders.remove(user, b.id),
      'POST /api/assets/rename': (b) => library.assets.rename(user, b.id, b.name),
      'POST /api/assets/move': (b) => library.assets.move(user, b.id, b.folder),
      'POST /api/assets/delete': (b) => library.assets.remove(user, b.id),
    }[route];
    if (libAction) { await libAction(await readJson(req)); return send(res, 204); }
    if (route === 'POST /api/assets') return send(res, 201, await library.assets.upload(user, qs('folder'), req, qs('name')));
    if (req.method === 'GET' && p[0] === 'assets' && p[2] === 'file' && p.length === 3) {
      return serveFile(req, res, await library.assets.open(user, p[1], req.headers.range));
    }

    // Rule Sets (stored on this server)
    if (route === 'POST /api/rulesets') {
      if (!user.gm) throw new HttpError(403, 'Only a GM can add Rule Sets.');
      const body = await readJson(req, { max: MAX_RULESET });
      return send(res, 201, { id: ruleSets.add(user, body) });
    }
    if (req.method === 'DELETE' && p[0] === 'rulesets' && p.length === 2) {
      if (!user.gm) throw new HttpError(403, 'Only a GM can remove Rule Sets.');
      ruleSets.remove(p[1]);
      return send(res, 204);
    }

    // Data Sets: /api/datasets/<ruleSet>[/<kind>|/entry/<id>]
    if (p[0] === 'datasets') {
      const rsId = p[1];
      if (req.method === 'GET' && p.length === 2) return send(res, 200, { counts: dataSets.counts(user, rsId) });
      // Catalogs: ready-made entries bundled with the Rule Set (GET lists them, POST adds one's missing entries).
      if (p[2] === 'catalogs') {
        if (req.method === 'GET' && p.length === 3) return send(res, 200, { catalogs: dataSets.catalogs(user, rsId) });
        if (req.method === 'POST' && p.length === 4) return send(res, 200, dataSets.loadCatalog(user, rsId, p[3], { replace: !!(await readJson(req)).replace }));
      }
      // Who can be given an entry: the GM and the Players of the games the GM runs.
      if (route.startsWith('GET ') && p[2] === 'players' && p.length === 3) {
        if (!user.gm) throw new HttpError(403, 'Only a GM can give entries to Players.');
        return send(res, 200, { players: playersOf(user) });
      }
      // Give to player: the GM hands an entry (a character) to a Player of one of their games, or takes it back.
      if (p[2] === 'entry' && p[4] === 'owner' && p.length === 5 && req.method === 'PUT') {
        if (!user.gm) throw new HttpError(403, 'Only a GM can give entries to Players.');
        const to = Number((await readJson(req)).accountId);
        if (to !== user.id && !playersOf(user).some((x) => x.id === to)) throw new HttpError(400, 'That account is not in one of your games.');
        return send(res, 200, dataSets.setOwner(user, rsId, p[3], to));
      }
      if (p[2] === 'entry' && p.length === 4) {
        if (req.method === 'GET') return send(res, 200, qs('refs') ? dataSets.readWithRefs(user, rsId, p[3]) : dataSets.read(user, rsId, p[3]));
        if (req.method === 'PUT') { const b = await readJson(req, { max: MAX_ENTRY }); return send(res, 200, dataSets.update(user, rsId, p[3], b.data, b.version)); }
        if (req.method === 'DELETE') { dataSets.remove(user, rsId, p[3]); return send(res, 204); }
      }
      if (p.length === 3) {
        if (req.method === 'GET') return send(res, 200, { entries: dataSets.list(user, rsId, p[2]) });
        if (req.method === 'POST') { const b = await readJson(req, { max: MAX_ENTRY }); return send(res, 201, dataSets.create(user, rsId, p[2], b.data)); }
      }
    }

    // Modules
    if (route === 'POST /api/import/foundry') {
      // The ZIP goes to a temporary file (it can be large); the importer reads it from there.
      if (!user.gm) throw new HttpError(403, 'Only a GM can import modules.');
      const ruleSetId = qs('ruleSet');
      ruleSets.get(ruleSetId);
      if (Number(req.headers['content-length'] ?? 0) > MAX_IMPORT) throw new HttpError(413, 'A module ZIP can be at most 2 GB.');
      const tmp = join(assetDir, `tmp-${randomBytes(8).toString('hex')}.zip`);
      try {
        await writeCapped(req, tmp, MAX_IMPORT);
        return send(res, 201, await importFoundry({ zipPath: tmp, user, ruleSetId, ruleSets, dataSets, modules, library }));
      } finally { await rm(tmp, { force: true }); }
    }
    // Module import from text: a webpage the server fetches, then (optionally) Claude sorting it, then Create.
    if (route === 'GET /api/ai') return send(res, 200, ai.status(user));
    if (route === 'POST /api/import/webpage') {
      if (!user.gm) throw new HttpError(403, 'Only a GM can import modules.');
      const { url: href } = await readJson(req);
      const r = await fetchRemote(href, { maxBytes: MAX_WEBPAGE, accept: 'text/html, application/xhtml+xml, text/plain;q=0.8' });
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)/i.test(r.contentType)) { r.body.destroy(); throw new HttpError(400, 'That address is not a webpage.'); }
      const chunks = [];
      let size = 0;
      for await (const c of r.body) { size += c.length; if (size > MAX_WEBPAGE) { r.body.destroy(); throw new HttpError(413, 'That page is larger than 5 MB.'); } chunks.push(c); }
      return send(res, 200, { url: r.url, html: Buffer.concat(chunks).toString('utf8'), plain: /^text\/plain/i.test(r.contentType) });
    }
    if (route === 'POST /api/import/ai/estimate' || route === 'POST /api/import/ai') {
      const b = await readJson(req, { max: MAX_TEXT_IMPORT });
      const rs = ruleSets.get(String(b.ruleSetId));
      let blocks;
      try { blocks = checkBlocks(b.blocks); } catch (e) { throw new HttpError(400, e.message); }
      if (route === 'POST /api/import/ai/estimate') return send(res, 200, ai.estimate(user, blocks, rs));
      // Closing the dialog (or the tab) cancels the call.
      const stop = new AbortController();
      res.on('close', () => { if (!res.writableEnded) stop.abort(); });
      const { answer, cost } = await ai.run(user, blocks, rs, Number(b.confirmed), stop.signal);
      return send(res, 200, { plan: checkAnswer(blocks, answer, rs), cost, left: ai.status(user).left });
    }
    // A picture a webpage shows, fetched for the browser (which can't read other sites' pictures itself).
    if (route === 'POST /api/import/picture') {
      if (!user.gm) throw new HttpError(403, 'Only a GM can import modules.');
      const { url: href } = await readJson(req);
      const r = await fetchRemote(href, { maxBytes: MAX_PICTURE, accept: 'image/png, image/jpeg, image/webp, image/gif' });
      const chunks = [];
      let size = 0;
      for await (const c of r.body) { size += c.length; if (size > MAX_PICTURE) { r.body.destroy(); throw new HttpError(413, 'That picture is larger than 25 MB.'); } chunks.push(c); }
      const bytes = Buffer.concat(chunks);
      const type = sniffBinary(bytes.subarray(0, 64 * 1024));
      if (type?.kind !== 'image') throw new HttpError(415, 'That address is not a PNG, JPEG, WebP or GIF picture.');
      res.writeHead(200, { 'Content-Type': type.mime, 'Content-Length': bytes.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    }
    if (route === 'POST /api/import/ai/maps/estimate' || route === 'POST /api/import/ai/maps') {
      const b = await readJson(req, { max: MAX_MAP_READ });
      const titles = (Array.isArray(b.titles) ? b.titles : []).slice(0, 500).map((t) => cleanUser(t).slice(0, 120));
      const maps = (Array.isArray(b.maps) ? b.maps : []).slice(0, MAX_MAPS + 1).map((m) => ({ name: cleanUser(m?.name).slice(0, 120) || 'Map', width: m?.width, height: m?.height, media: m?.media, data: m?.data }));
      if (route === 'POST /api/import/ai/maps/estimate') return send(res, 200, ai.estimateMaps(user, maps.map(({ name, width, height }) => ({ name, width, height })), titles));
      // Each picture must be what it says: a PNG or JPEG of the size given.
      for (const m of maps) {
        if (!['image/png', 'image/jpeg'].includes(m.media) || typeof m.data !== 'string' || m.data.length > Math.ceil((MAX_MAP_PICTURE * 4) / 3)) throw new HttpError(400, 'A map picture must be a PNG or JPEG of at most 5 MB.');
        const t = sniffBinary(Buffer.from(m.data.slice(0, 90000), 'base64'));
        if (t?.mime !== m.media || t.width !== m.width || t.height !== m.height) throw new HttpError(400, 'A map picture is not the size it says.');
      }
      const stop = new AbortController();
      res.on('close', () => { if (!res.writableEnded) stop.abort(); });
      const { answer, cost } = await ai.runMaps(user, maps, titles, Number(b.confirmed), stop.signal);
      return send(res, 200, { ...checkMapAnswer(answer, maps), cost, left: ai.status(user).left });
    }
    if (route === 'POST /api/import/text') {
      if (!user.gm) throw new HttpError(403, 'Only a GM can import modules.');
      const b = await readJson(req, { max: MAX_TEXT_IMPORT });
      const rs = ruleSets.get(String(b.ruleSetId));
      let blocks;
      try { blocks = checkBlocks(b.blocks); } catch (e) { throw new HttpError(400, e.message); }
      return send(res, 201, createTextModule(user, rs, blocks, b));
    }
    if (route === 'GET /api/modules') return send(res, 200, { modules: modules.list(user) });
    if (route === 'POST /api/modules') return send(res, 201, modules.create(user, (await readJson(req, { max: MAX_MODULE })).data));
    if (p[0] === 'modules' && p.length === 2) {
      if (req.method === 'GET') return send(res, 200, modules.read(user, p[1]));
      if (req.method === 'PUT') { const b = await readJson(req, { max: MAX_MODULE }); return send(res, 200, modules.save(user, p[1], b.data, b.version)); }
      if (req.method === 'DELETE') { modules.remove(user, p[1]); return send(res, 204); }
    }
    throw new HttpError(404, 'Not found.');
  }

  async function serveStatic(req, res, url) {
    if (!staticDir) throw new HttpError(404, 'Not found.');
    let path = normalize(join(staticDir, decodeURIComponent(url.pathname)));
    if (!path.startsWith(staticDir)) throw new HttpError(404, 'Not found.');
    try { if ((await stat(path)).isDirectory()) path = join(path, 'index.html'); } catch { path = join(staticDir, 'index.html'); }
    const body = await readFile(path);
    res.writeHead(200, { 'Content-Type': STATIC_TYPES[extname(path)] ?? 'application/octet-stream',
      'Cache-Control': url.pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(body);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else await serveStatic(req, res, url);
    } catch (e) {
      if (!(e instanceof HttpError)) log(e);
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) send(res, status, { error: e instanceof HttpError ? e.message : 'Something went wrong on the server.', ...(e.extra ?? {}) }, e.headers ?? {});
      else res.end();
    }
  });

  // The table: ws://host/ws?game=<id>, signed in by the session cookie.
  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url, 'http://x');
    const account = url.pathname === '/ws' && (sameOrigin(req) || !req.headers.origin) ? accountOf(req) : null;
    const member = account && memberOf(account, Number(url.searchParams.get('game')));
    if (!member) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    acceptUpgrade(req, socket, (conn) => tables.connect(conn, member));
  });

  server.on('close', () => db.close());
  return server;
}

