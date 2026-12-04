// The server's SQLite database (node:sqlite, no dependencies). One file holds accounts, games, the asset
// library's records, the server's Rule Sets and Data Sets, modules, and each game's table.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id            INTEGER PRIMARY KEY,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS games (
    id         INTEGER PRIMARY KEY,
    room       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    join_hash  TEXT NOT NULL,
    ruleset_id TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES accounts(id),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memberships (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    role       TEXT NOT NULL CHECK (role IN ('gm', 'player')),
    PRIMARY KEY (account_id, game_id)
  );

  -- Asset library: one folder tree for the server; the root row has parent_id NULL.
  CREATE TABLE IF NOT EXISTS asset_folders (
    id         INTEGER PRIMARY KEY,
    parent_id  INTEGER REFERENCES asset_folders(id),
    name       TEXT NOT NULL,
    players    INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS asset_folders_name ON asset_folders(parent_id, name COLLATE NOCASE);
  CREATE TABLE IF NOT EXISTS assets (
    id        INTEGER PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES asset_folders(id),
    name      TEXT NOT NULL,
    kind      TEXT NOT NULL,
    mime      TEXT NOT NULL,
    bytes     INTEGER NOT NULL,
    width     INTEGER,
    height    INTEGER,
    file      TEXT NOT NULL UNIQUE,
    added_by  INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    added_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS assets_folder ON assets(folder_id);

  -- Rule Sets a GM loaded onto this server (the bundled ones are files and are not stored).
  CREATE TABLE IF NOT EXISTS rulesets (
    id         TEXT PRIMARY KEY,
    json       TEXT NOT NULL,
    added_by   INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    updated_at INTEGER NOT NULL
  );

  -- Data Sets: one shared set per server and Rule Set. Each entry is one kind's data, checked by its Rule Set.
  CREATE TABLE IF NOT EXISTS entries (
    id         TEXT PRIMARY KEY,
    ruleset_id TEXT NOT NULL,
    kind       TEXT NOT NULL,
    owner_id   INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    title      TEXT NOT NULL,
    data       TEXT NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS entries_kind ON entries(ruleset_id, kind);

  -- Modules in the V02 module format (manifest, maps, story pages, tree), one JSON document each.
  CREATE TABLE IF NOT EXISTS modules (
    id         TEXT PRIMARY KEY,
    ruleset_id TEXT NOT NULL,
    name       TEXT NOT NULL,
    owner_id   INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
    data       TEXT NOT NULL,
    version    INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  -- Each game's table: the map on show and its tokens.
  CREATE TABLE IF NOT EXISTS tables (
    game_id    INTEGER PRIMARY KEY REFERENCES games(id) ON DELETE CASCADE,
    state      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS rolls (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
    account_id INTEGER NOT NULL,
    username   TEXT NOT NULL,
    label      TEXT NOT NULL,
    result     TEXT NOT NULL,
    total      INTEGER NOT NULL,
    secret     INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS rolls_game ON rolls(game_id, id);
`;

export const ROLL_LOG_SIZE = 100;
/** The asset folders a new library starts with. */
export const DEFAULT_FOLDERS = ['Maps', 'Tokens', 'Handouts', 'Others'];

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  if (!db.prepare('SELECT id FROM asset_folders WHERE parent_id IS NULL').get()) {
    db.prepare('INSERT INTO asset_folders (parent_id, name, players, created_at) VALUES (NULL, ?, 0, ?)').run('Library', Date.now());
  }
  // A new library starts with the usual folders, once: a GM may rename or delete them afterwards.
  if (db.prepare('PRAGMA user_version').get().user_version < 1) {
    const root = db.prepare('SELECT id FROM asset_folders WHERE parent_id IS NULL').get().id;
    const add = db.prepare('INSERT OR IGNORE INTO asset_folders (parent_id, name, players, created_at) VALUES (?, ?, 0, ?)');
    for (const name of DEFAULT_FOLDERS) add.run(root, name, Date.now());
    db.exec('PRAGMA user_version = 1');
  }
  const cache = new Map();
  /** A prepared statement, made once. */
  const q = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  /** Runs fn in a transaction. */
  const tx = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return { raw: db, q, tx, close: () => db.close() };
}

export const isUnique = (e) => /UNIQUE constraint failed/.test(String(e?.message));
