import type { Db } from './db.ts';
import { Refusal } from './http.ts';

// The only place that reads or writes songs and shares. Every statement is bound to a user id.
// A real song takes 2..5 KB sealed. The library is sent whole, so its limit also bounds the memory of
// the process: 30 people reading full libraries at once must fit (see docs/SECURITY.md).
export const QUOTA = { songs: 300, bytes: 1024 * 1024, shares: 200, groups: 20, members: 200, groupSongs: 200 };
export type SongRow = { id: string; version: number; updated_at: number; blob: string };

export class Library {
  readonly #db: Db;
  constructor(db: Db) { this.#db = db; }

  songs = (user: number) => this.#db.all<SongRow>('SELECT id, version, updated_at, blob FROM songs WHERE user_id = ? ORDER BY updated_at', user);
  song = (user: number, id: string) => this.#db.get<SongRow>('SELECT id, version, updated_at, blob FROM songs WHERE user_id = ? AND id = ?', user, id);

  /**
   * `base` is the version the edit started from (0 = new). `op` makes a repeated request harmless.
   * `tried` lists earlier attempts of the same device whose answers never arrived: if one of them
   * did get through, the new edit continues from it instead of looking like a conflict.
   */
  save(user: number, id: string, base: number, op: string, blob: string, tried: string[] = []): { version: number } {
    return this.#db.transaction(() => {
      const now = this.#db.get<{ version: number; last_op: string }>('SELECT version, last_op FROM songs WHERE user_id = ? AND id = ?', user, id);
      if (now?.last_op === op) return { version: now.version };
      if (now && tried.includes(now.last_op)) base = now.version;
      if ((now?.version ?? 0) !== base) throw new Refusal(409, 'changed_elsewhere');
      const used = this.#db.get<{ n: number; bytes: number }>('SELECT count(*) n, coalesce(sum(length(blob)), 0) bytes FROM songs WHERE user_id = ? AND id <> ?', user, id)!;
      if (used.n >= QUOTA.songs || used.bytes + blob.length > QUOTA.bytes) throw new Refusal(409, 'library_full');
      this.#db.run('INSERT INTO songs VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET blob = excluded.blob, version = excluded.version, last_op = excluded.last_op, updated_at = excluded.updated_at',
        user, id, blob, base + 1, op, Date.now());
      return { version: base + 1 };
    });
  }
  remove = (user: number, id: string) => this.#db.run('DELETE FROM songs WHERE user_id = ? AND id = ?', user, id) > 0;

  shares = (user: number) => this.#db.all<{ id: string; note: string; created_at: number }>('SELECT id, note, created_at FROM shares WHERE user_id = ? ORDER BY created_at', user);
  addShare(user: number, id: string, blob: string, note: string) {
    this.#db.transaction(() => {
      if (this.#db.get<{ n: number }>('SELECT count(*) n FROM shares WHERE user_id = ?', user)!.n >= QUOTA.shares) throw new Refusal(409, 'too_many_shares');
      const same = this.#db.get<{ user_id: number }>('SELECT user_id FROM shares WHERE id = ?', id);
      if (same) { if (same.user_id === user) return; throw new Refusal(409, 'bad_id'); }
      this.#db.run('INSERT INTO shares VALUES (?, ?, ?, ?, ?)', id, user, blob, note, Date.now());
    });
  }
  /** Links of a person whose access was withdrawn stop working too. */
  openShare = (id: string) => this.#db.get<{ blob: string }>('SELECT s.blob FROM shares s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND u.disabled_at IS NULL', id);
  removeShare = (user: number, id: string) => this.#db.run('DELETE FROM shares WHERE user_id = ? AND id = ?', user, id) > 0;

  groupKeys = (user: number) => this.#db.all<{ id: string; info: string; group_key: string }>(
    'SELECT g.id, g.info, m.group_key FROM members m JOIN groups g ON g.id = m.group_id WHERE m.user_id = ? ORDER BY g.created_at', user);
  isMember = (user: number, group: string) => !!this.#db.get('SELECT 1 x FROM members WHERE group_id = ? AND user_id = ?', group, user);
  groupSongs = (user: number, group: string) => this.#db.all<{ id: string; blob: string; updated_at: number; mine: number }>(
    `SELECT s.id, s.blob, s.updated_at, coalesce(s.user_id = ?1, 0) mine FROM group_songs s
     WHERE s.group_id = ?2 AND EXISTS (SELECT 1 FROM members m WHERE m.group_id = ?2 AND m.user_id = ?1) ORDER BY s.updated_at`, user, group);
  putGroupSong(user: number, group: string, id: string, blob: string) {
    this.#db.transaction(() => {
      if (!this.isMember(user, group)) throw new Refusal(404, 'not_found');
      const now = this.#db.get<{ user_id: number | null }>('SELECT user_id FROM group_songs WHERE group_id = ? AND id = ?', group, id);
      if (now && now.user_id !== user) throw new Refusal(403, 'not_yours');
      const used = this.#db.get<{ n: number; bytes: number }>('SELECT count(*) n, coalesce(sum(length(blob)), 0) bytes FROM group_songs WHERE group_id = ? AND id <> ?', group, id)!;
      if (used.n >= QUOTA.groupSongs || used.bytes + blob.length > QUOTA.bytes) throw new Refusal(409, 'library_full');
      this.#db.run('INSERT INTO group_songs VALUES (?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET blob = excluded.blob, updated_at = excluded.updated_at', group, id, user, blob, Date.now());
    });
  }
}
