import { DatabaseSync } from 'node:sqlite';

// Everything a person writes is an opaque blob here. Readable columns are ids, dates, sizes and
// the name on the invitation, typed by the owner or, with the choir link, by the person.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, auth_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_day TEXT NOT NULL,
  disabled_at INTEGER) STRICT;
CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, is_owner INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE) STRICT;
-- The one link for the whole choir: no row, no way in. The link itself is sealed with the key of the owner who made it.
CREATE TABLE IF NOT EXISTS choir (
  id INTEGER PRIMARY KEY CHECK (id = 1), token_hash TEXT NOT NULL, sealed TEXT NOT NULL,
  created_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE IF NOT EXISTS songs (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, id TEXT NOT NULL,
  blob TEXT NOT NULL, version INTEGER NOT NULL, last_op TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blob TEXT NOT NULL, note TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS shares_user ON shares(user_id);
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  info TEXT NOT NULL, join_hash TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS members (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  id TEXT NOT NULL, group_key TEXT NOT NULL, name TEXT NOT NULL, joined_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS members_user ON members(user_id);
CREATE TABLE IF NOT EXISTS group_songs (
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE, id TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  blob TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (group_id, id)) STRICT, WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client TEXT NOT NULL, created_at INTEGER NOT NULL, last_day TEXT NOT NULL) STRICT;
CREATE INDEX IF NOT EXISTS grants_user ON grants(user_id);
CREATE TABLE IF NOT EXISTS tokens (
  hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('code','access','refresh')), wrapped TEXT NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER, binding TEXT) STRICT, WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS tokens_grant ON tokens(grant_id);
`;

type Value = string | number | null;
export class Db {
  readonly raw: DatabaseSync;
  constructor(path: string) {
    this.raw = new DatabaseSync(path);
    // secure_delete: deleted rows are overwritten, not just unlinked. Small cache: a small machine.
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=3000; PRAGMA cache_size=-2000;');
    this.raw.exec(SCHEMA);
  }
  #cache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  #prepare(sql: string) {
    let s = this.#cache.get(sql);
    if (!s) this.#cache.set(sql, s = this.raw.prepare(sql));
    return s;
  }
  get<T>(sql: string, ...args: Value[]): T | undefined { return this.#prepare(sql).get(...args) as T | undefined; }
  all<T>(sql: string, ...args: Value[]): T[] { return this.#prepare(sql).all(...args) as T[]; }
  run(sql: string, ...args: Value[]): number { return Number(this.#prepare(sql).run(...args).changes); }
  /** Synchronous on purpose: no await can slip another request into the middle. */
  transaction<T>(work: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try { const out = work(); this.raw.exec('COMMIT'); return out; } catch (e) { this.raw.exec('ROLLBACK'); throw e; }
  }
  setting(name: string, make: () => string): string {
    this.run('INSERT OR IGNORE INTO settings VALUES (?, ?)', name, make());
    return this.get<{ value: string }>('SELECT value FROM settings WHERE name = ?', name)!.value;
  }
  close() { this.raw.close(); }
}
