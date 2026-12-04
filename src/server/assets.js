// The asset library: folders, uploads, file serving and who may see what. Ported from SimpleVTT V01: GMs see
// every folder; Players see only folders marked "Open to Players" (or inside one) and may upload there.
import { mkdirSync, readdirSync, rmSync, createReadStream } from 'node:fs';
import { open, rename, rm, stat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { HttpError } from './http.js';
import { sniffBinary, sniffText, claimsText, LIMITS, ACCEPTED } from './sniff.js';
import { isUnique } from './db.js';

const NOT_FOUND = () => new HttpError(404, 'Not found.');
const BAD_NAME = /[\\/\u0000-\u001f\u007f]/;
const MB = 1024 * 1024;
const toId = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);

function cleanName(value, max, what) {
  const name = String(value ?? '').trim();
  if (!name || name.length > max || BAD_NAME.test(name)) throw new HttpError(400, `${what} must be 1 to ${max} characters, without / or \\.`);
  return name;
}
const tidyName = (v) => String(v ?? '').replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120) || 'untitled';

const ASSET_COLS = `a.id, a.folder_id AS folderId, a.name, a.kind, a.mime, a.bytes, a.width, a.height, a.file,
  a.added_by AS addedById, u.username AS addedBy, a.added_at AS addedAt`;

export function createLibrary({ db, assetDir }) {
  mkdirSync(assetDir, { recursive: true });
  for (const f of readdirSync(assetDir)) if (f.startsWith('tmp-')) rmSync(join(assetDir, f), { force: true });
  const { q } = db;

  const folder = (id) => {
    const f = q('SELECT id, parent_id AS parentId, name, players FROM asset_folders WHERE id = ?').get(id);
    return f ? { ...f, players: f.players === 1 } : undefined;
  };
  const asset = (id) => q(`SELECT ${ASSET_COLS} FROM assets a LEFT JOIN accounts u ON u.id = a.added_by WHERE a.id = ?`).get(id);
  const rootId = () => q('SELECT id FROM asset_folders WHERE parent_id IS NULL').get().id;

  function isOpen(folderId) {
    for (let f = folder(folderId); f; f = f.parentId == null ? undefined : folder(f.parentId)) if (f.players) return true;
    return false;
  }
  function seeFolder(user, id) {
    const f = folder(toId(id));
    if (!f || !(user.gm || isOpen(f.id))) throw NOT_FOUND();
    return f;
  }
  function seeAsset(user, id) {
    const a = asset(toId(id));
    if (!a || !(user.gm || isOpen(a.folderId))) throw NOT_FOUND();
    return a;
  }
  const gmOnly = (user) => { if (!user.gm) throw new HttpError(403, 'Only a GM can do that.'); };
  const canDelete = (user, a) => user.gm || (a.addedById === user.id && isOpen(a.folderId));
  const nonRoot = (f) => { if (f.parentId == null) throw new HttpError(400, 'The top level cannot be changed.'); return f; };
  const publicAsset = (user) => ({ file, addedById, ...a }) => ({ ...a, canDelete: canDelete(user, { ...a, addedById }), url: `/api/assets/${a.id}/file` });

  function tree(user) {
    const all = q('SELECT id, parent_id AS parentId, name, players FROM asset_folders ORDER BY name COLLATE NOCASE').all()
      .map((f) => ({ ...f, players: f.players === 1 }));
    if (user.gm) return { gm: true, rootId: rootId(), folders: all.map((f) => ({ ...f, open: isOpen(f.id) })) };
    // Players: only open folders; the topmost open ones become top level, so closed folders' names never leave.
    const open = all.filter((f) => isOpen(f.id));
    const ids = new Set(open.map((f) => f.id));
    return { gm: false, rootId: null, folders: open.map((f) => ({ ...f, parentId: ids.has(f.parentId) ? f.parentId : null, open: true })) };
  }

  function list(user, folderId) {
    const f = seeFolder(user, folderId);
    return q(`SELECT ${ASSET_COLS} FROM assets a LEFT JOIN accounts u ON u.id = a.added_by WHERE a.folder_id = ? ORDER BY a.name COLLATE NOCASE, a.id`)
      .all(f.id).map(publicAsset(user));
  }

  /** Every asset this user can see of one kind (for pickers): [{id, name, kind, url, width, height, folder}]. */
  function all(user, kind) {
    return q(`SELECT ${ASSET_COLS} FROM assets a LEFT JOIN accounts u ON u.id = a.added_by ${kind ? 'WHERE a.kind = ?' : ''} ORDER BY a.name COLLATE NOCASE`)
      .all(...(kind ? [kind] : [])).filter((a) => user.gm || isOpen(a.folderId)).map(publicAsset(user));
  }

  const folders = {
    create(user, parentId, name) {
      const parent = seeFolder(user, parentId);
      gmOnly(user);
      try {
        return Number(q('INSERT INTO asset_folders (parent_id, name, players, created_at) VALUES (?, ?, 0, ?)')
          .run(parent.id, cleanName(name, 80, 'Folder names'), Date.now()).lastInsertRowid);
      } catch (e) { if (isUnique(e)) throw new HttpError(409, 'A folder with that name is already there.'); throw e; }
    },
    rename(user, id, name) {
      const f = nonRoot(seeFolder(user, id));
      gmOnly(user);
      try { q('UPDATE asset_folders SET name = ? WHERE id = ?').run(cleanName(name, 80, 'Folder names'), f.id); } catch (e) {
        if (isUnique(e)) throw new HttpError(409, 'A folder with that name is already there.');
        throw e;
      }
    },
    mark(user, id, players) {
      const f = nonRoot(seeFolder(user, id));
      gmOnly(user);
      q('UPDATE asset_folders SET players = ? WHERE id = ?').run(players ? 1 : 0, f.id);
    },
    remove(user, id) {
      const f = nonRoot(seeFolder(user, id));
      gmOnly(user);
      const used = q('SELECT (SELECT COUNT(*) FROM asset_folders WHERE parent_id = ?) + (SELECT COUNT(*) FROM assets WHERE folder_id = ?) AS n').get(f.id, f.id).n;
      if (used) throw new HttpError(409, 'Only empty folders can be deleted.');
      q('DELETE FROM asset_folders WHERE id = ?').run(f.id);
    },
  };

  async function ingest(user, folderId, source, { name, contentType = '', declaredLength = null }) {
    const f = seeFolder(user, folderId);
    if (declaredLength !== null && declaredLength > LIMITS.binary) throw tooLarge(LIMITS.binary);
    const tmp = join(assetDir, `tmp-${randomBytes(8).toString('hex')}`);
    let kept = false;
    try {
      const bytes = await writeCapped(source, tmp, LIMITS.binary);
      const fh = await open(tmp, 'r');
      const head = Buffer.alloc(Math.min(bytes, 64 * 1024));
      try { await fh.read(head, 0, head.length, 0); } finally { await fh.close(); }
      let type = sniffBinary(head);
      if (!type && claimsText({ name, contentType })) {
        if (bytes > LIMITS.text) throw tooLarge(LIMITS.text, 'Text files');
        type = sniffText(await readFile(tmp), { name, contentType });
      }
      if (!type) throw new HttpError(415, `Unsupported file type. The library accepts ${ACCEPTED}.`);
      const file = `${randomBytes(16).toString('hex')}.${type.ext}`;
      await rename(tmp, join(assetDir, file));
      kept = true;
      try {
        const id = Number(q(`INSERT INTO assets (folder_id, name, kind, mime, bytes, width, height, file, added_by, added_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(f.id, tidyName(name), type.kind, type.mime, bytes, type.width ?? null,
          type.height ?? null, file, user.id, Date.now()).lastInsertRowid);
        return publicAsset(user)(asset(id));
      } catch (e) { await rm(join(assetDir, file), { force: true }); throw e; }
    } finally {
      if (!kept) await rm(tmp, { force: true });
    }
  }

  const assets = {
    upload: (user, folderId, req, name) => ingest(user, folderId, req, {
      name: name || 'untitled',
      contentType: String(req.headers['content-type'] || ''),
      declaredLength: req.headers['content-length'] ? Number(req.headers['content-length']) : null,
    }),
    /** Throws unless the user can see the asset (a module may only use pictures its maker can see). */
    check: (user, id) => { seeAsset(user, id); },
    /** Adds a file the server already has (sample content), with the same checks as an upload. */
    keep: (user, folderId, stream, name) => ingest(user, folderId, stream, { name }),
    rename(user, id, name) {
      const a = seeAsset(user, id);
      gmOnly(user);
      q('UPDATE assets SET name = ? WHERE id = ?').run(cleanName(name, 120, 'Asset names'), a.id);
    },
    move(user, id, folderId) {
      const a = seeAsset(user, id);
      const f = seeFolder(user, folderId);
      gmOnly(user);
      q('UPDATE assets SET folder_id = ? WHERE id = ?').run(f.id, a.id);
    },
    async remove(user, id) {
      const a = seeAsset(user, id);
      if (!canDelete(user, a)) throw new HttpError(403, 'You can only delete assets you added.');
      q('DELETE FROM assets WHERE id = ?').run(a.id);
      await rm(join(assetDir, a.file), { force: true });
    },
    open: (user, id, range) => openRecord(seeAsset(user, id), range),
    /** Opens a file without the folder rules, for callers that checked access their own way (the table's map). */
    openFile(id, range) {
      const a = asset(toId(id));
      if (!a) throw NOT_FOUND();
      return openRecord(a, range);
    },
    exists: (id) => !!asset(toId(id)),
  };

  async function openRecord(a, rangeHeader) {
    const path = join(assetDir, a.file);
    let size, mtime;
    try { ({ size, mtimeMs: mtime } = await stat(path)); } catch { throw NOT_FOUND(); }
    let range = null;
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(rangeHeader ?? '').trim());
    if (rangeHeader && m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : size - Number(m[2]);
      let end = m[1] && m[2] ? Number(m[2]) : size - 1;
      start = Math.max(0, start); end = Math.min(end, size - 1);
      if (start > end || start >= size) throw new HttpError(416, 'Range not satisfiable.', { 'Content-Range': `bytes */${size}` });
      range = { start, end };
    }
    return { asset: a, size, range, etag: `"${a.id}-${size}-${Math.trunc(mtime)}"`, stream: () => createReadStream(path, range ?? {}) };
  }

  return { tree, list, all, folders, assets, isOpen, rootId };
}

function tooLarge(limit, what = 'Files') {
  return new HttpError(413, `${what} can be at most ${Math.round(limit / MB)} MB.`);
}

/** Writes a byte source to `path`, stopping with 413 once it passes `limit`. */
export async function writeCapped(source, path, limit) {
  const fh = await open(path, 'wx');
  let bytes = 0;
  try {
    for await (const chunk of source) {
      bytes += chunk.length;
      if (bytes > limit) throw tooLarge(limit);
      await fh.write(chunk);
    }
  } finally { await fh.close(); }
  return bytes;
}
