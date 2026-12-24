import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from './db.ts';
import { Refusal } from './http.ts';
import { context, derive, newId, open, randomToken, seal, sha256 } from '../shared/crypto.ts';

// OAuth 2.1 for assistants. The key that opens the songs travels only inside the code and the
// tokens: the database holds a token hash and the key wrapped by that token, so neither the
// database nor a backup can open anything without a token that lives at the assistant.

const HOUR = 3600_000, DAY = 24 * HOUR;
const CODE_LIFE = 5 * 60_000, ACCESS_LIFE = HOUR, REFRESH_LIFE = 90 * DAY, REFRESH_GRACE = 60_000, KEY_LIFE = 3650 * DAY;
export const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

export type Binding = { client_id: string; redirect_uri: string; challenge: string };
export type Grant = { grantId: string; userId: number; vault: string };
type Token = { hash: string; grant_id: string; kind: string; wrapped: string; expires_at: number; used_at: number | null; binding: string | null; user_id: number };

const text = (v: unknown, max = 2000): string => { if (typeof v !== 'string' || !v || v.length > max) throw new OAuthError('invalid_request'); return v; };
export class OAuthError extends Error {
  readonly code: string; readonly status: number;
  constructor(code: string, message = code, status = 400) { super(message); this.code = code; this.status = status; }
}

export class OAuth {
  readonly resource: string;
  readonly #db: Db; readonly #origin: string; readonly #hosts: string[]; readonly #secret: string;
  constructor(db: Db, origin: string, hosts: string[]) {
    this.#db = db; this.#origin = origin; this.#hosts = hosts;
    this.resource = origin + '/mcp';
    this.#secret = db.setting('client_id_secret', () => randomBytes(32).toString('base64url'));
  }

  resourceMetadata = () => ({
    resource: this.resource, authorization_servers: [this.#origin], scopes_supported: ['songs', 'offline_access'],
    bearer_methods_supported: ['header'], resource_name: 'Держи ноту',
  });
  serverMetadata = () => ({
    issuer: this.#origin,
    authorization_endpoint: this.#origin + '/oauth/authorize',
    token_endpoint: this.#origin + '/oauth/token',
    registration_endpoint: this.#origin + '/oauth/register',
    response_types_supported: ['code'], response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['songs', 'offline_access'],
    authorization_response_iss_parameter_supported: true,
  });
  challenge = () => `Bearer resource_metadata="${this.#origin}/.well-known/oauth-protected-resource/mcp", scope="songs"`;

  /** Only well-known assistants and programs on the person's own computer may receive a code. */
  redirectAllowed(uri: string): boolean {
    let u: URL;
    try { u = new URL(uri); } catch { return false; }
    if (u.username || u.password || u.hash) return false;
    if (u.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    return u.protocol === 'https:' && !u.port && this.#hosts.includes(u.hostname);
  }

  /** The registration is the client_id itself, signed. Nothing is stored, so nobody can fill the disk. */
  register(body: Record<string, unknown>) {
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 10 || uris.some(u => typeof u !== 'string' || u.length > 500 || !this.redirectAllowed(u))) {
      throw new OAuthError('invalid_redirect_uri', `redirect_uris must be on ${this.#hosts.join(', ')} or on localhost`);
    }
    const name = typeof body.client_name === 'string' ? body.client_name.replace(/[^\p{L}\p{N} ._()-]/gu, '').trim().slice(0, 60) : '';
    const payload = Buffer.from(JSON.stringify({ n: name || 'Помощник', r: uris })).toString('base64url');
    return {
      client_id: `${payload}.${this.#sign(payload)}`, client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name || 'Помощник', redirect_uris: uris, token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope: 'songs offline_access',
    };
  }
  #sign = (payload: string) => createHmac('sha256', this.#secret).update(payload).digest('base64url');
  /**
   * Two kinds of client_id. An https address (Client ID Metadata Document) is only used as a name:
   * the document is not downloaded, because where the code may go is decided by redirectAllowed(),
   * which is stricter than anything the document could say. Otherwise it is our signed registration.
   */
  #client(id: string): { name: string; uris: string[] | null } {
    if (/^https:\/\/[^/]+\/./.test(id) && URL.canParse(id)) {
      const { hostname, pathname } = new URL(id), known: Record<string, string> = { 'claude.ai': 'Claude', 'claude.com': 'Claude', 'chatgpt.com': 'ChatGPT' };
      return { name: pathname.includes('claude-code') && known[hostname] ? 'Claude Code' : known[hostname] ?? hostname, uris: null };
    }
    const [payload = '', mac = ''] = id.split('.');
    const good = Buffer.from(this.#sign(payload)), got = Buffer.from(mac);
    if (good.length !== got.length || !timingSafeEqual(good, got)) throw new OAuthError('invalid_client', 'unknown client_id, register again', 401);
    const { n, r } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { n: string; r: string[] };
    return { name: n, uris: r };
  }

  /** Validates what the assistant put in the address of the consent page. */
  check(q: Record<string, unknown>): { client: string; host: string; binding: Binding } {
    const client_id = text(q.client_id, 8000), redirect_uri = text(q.redirect_uri);
    const client = this.#client(client_id);
    const loose = (u: string) => { const x = new URL(u); if (x.protocol === 'http:') x.port = ''; return x.href; };
    if (!this.redirectAllowed(redirect_uri) || client.uris && !client.uris.some(u => loose(u) === loose(redirect_uri))) throw new OAuthError('invalid_redirect_uri');
    if (q.response_type !== 'code') throw new OAuthError('unsupported_response_type');
    if (q.code_challenge_method !== 'S256') throw new OAuthError('invalid_request', 'PKCE with S256 is required');
    const challenge = text(q.code_challenge, 128);
    if (!/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new OAuthError('invalid_request', 'bad code_challenge');
    this.#checkResource(q.resource);
    return { client: client.name, host: new URL(redirect_uri).hostname, binding: { client_id, redirect_uri, challenge } };
  }
  #checkResource(v: unknown) {
    if (v === undefined || v === null || v === '') return;
    if (typeof v !== 'string' || ![this.resource, this.#origin, this.#origin + '/'].includes(v)) throw new OAuthError('invalid_target', `resource must be ${this.resource}`);
  }

  /** A long-lived key for agents that cannot open a sign-in page. Made in the browser, stored as a hash. */
  addKey(userId: number, keyHash: string, wrapped: string) {
    const now = Date.now();
    this.#db.transaction(() => {
      this.#room(userId);
      const grant = newId();
      this.#db.run('INSERT INTO grants VALUES (?, ?, ?, ?, ?)', grant, userId, 'Агент по ключу', now, today(now));
      this.#db.run("INSERT INTO tokens VALUES (?, ?, 'access', ?, ?, NULL, NULL)", keyHash, grant, wrapped, now + KEY_LIFE);
    });
  }
  #room(userId: number) {
    this.sweep();
    if (this.#db.get<{ n: number }>('SELECT count(*) n FROM grants WHERE user_id = ?', userId)!.n >= 20) throw new Refusal(409, 'too_many_assistants');
  }

  /** The browser made the code and wrapped the key with it; only the hash of the code comes here. */
  approve(userId: number, q: Record<string, unknown>, codeHash: string, wrapped: string) {
    const { client, binding } = this.check(q), now = Date.now();
    this.#db.transaction(() => {
      this.#room(userId);
      const grant = newId();
      this.#db.run('INSERT INTO grants VALUES (?, ?, ?, ?, ?)', grant, userId, client, now, today(now));
      this.#db.run("INSERT INTO tokens VALUES (?, ?, 'code', ?, ?, NULL, ?)", codeHash, grant, wrapped, now + CODE_LIFE, JSON.stringify(binding));
    });
  }

  async #find(raw: string, kind: string): Promise<{ row: Token; vault: string } | null> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    const row = this.#db.get<Token>(
      `SELECT t.*, g.user_id FROM tokens t JOIN grants g ON g.id = t.grant_id JOIN users u ON u.id = g.user_id
       WHERE t.hash = ? AND t.kind = ? AND t.expires_at > ? AND u.disabled_at IS NULL`, await sha256(raw), kind, Date.now());
    if (!row) return null;
    const { vault } = await open<{ vault: string }>(await derive(raw, 'wrap'), context.grant, row.wrapped);
    return { row, vault };
  }
  async #issue(grantId: string, vault: string, replaces: { hash: string; grace: number }) {
    const access = randomToken(), refresh = randomToken(), now = Date.now();
    const wrap = async (t: string) => [await sha256(t), await seal(await derive(t, 'wrap'), context.grant, { vault })] as const;
    const [a, r] = [await wrap(access), await wrap(refresh)];
    this.#db.transaction(() => {
      // Claimed inside the transaction: of two simultaneous requests with one code only one wins.
      const claimed = this.#db.run('UPDATE tokens SET used_at = ? WHERE hash = ? AND (used_at IS NULL OR used_at > ?)', now, replaces.hash, now - replaces.grace);
      if (!claimed) throw new OAuthError('invalid_grant');
      this.#db.run("INSERT INTO tokens VALUES (?, ?, 'access', ?, ?, NULL, NULL)", a[0], grantId, a[1], now + ACCESS_LIFE);
      this.#db.run("INSERT INTO tokens VALUES (?, ?, 'refresh', ?, ?, NULL, NULL)", r[0], grantId, r[1], now + REFRESH_LIFE);
      this.sweep(now);
    });
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_LIFE / 1000, refresh_token: refresh, scope: 'songs offline_access' };
  }

  async token(form: URLSearchParams) {
    const get = (k: string) => form.get(k) ?? undefined;
    this.#checkResource(get('resource'));
    const type = get('grant_type');
    if (type === 'authorization_code') {
      const found = await this.#find(text(get('code')), 'code');
      if (!found) throw new OAuthError('invalid_grant');
      const b = JSON.parse(found.row.binding!) as Binding;
      if (found.row.used_at) { this.#db.run('DELETE FROM grants WHERE id = ?', found.row.grant_id); throw new OAuthError('invalid_grant'); }
      const proof = createHash('sha256').update(text(get('code_verifier'), 256)).digest('base64url');
      if (proof !== b.challenge || get('client_id') !== b.client_id || get('redirect_uri') !== b.redirect_uri) throw new OAuthError('invalid_grant');
      return this.#issue(found.row.grant_id, found.vault, { hash: found.row.hash, grace: 0 });
    }
    if (type === 'refresh_token') {
      const found = await this.#find(text(get('refresh_token')), 'refresh');
      if (!found) throw new OAuthError('invalid_grant');
      // A lost answer is retried within a minute. Later reuse means the token leaked: cut the assistant off.
      if (found.row.used_at && found.row.used_at < Date.now() - REFRESH_GRACE) {
        this.#db.run('DELETE FROM grants WHERE id = ?', found.row.grant_id);
        throw new OAuthError('invalid_grant');
      }
      return this.#issue(found.row.grant_id, found.vault, { hash: found.row.hash, grace: REFRESH_GRACE });
    }
    throw new OAuthError('unsupported_grant_type');
  }

  async authenticate(header: string | undefined): Promise<Grant | null> {
    const raw = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? '')?.[1];
    const found = raw ? await this.#find(raw, 'access') : null;
    if (!found) return null;
    this.#db.run('UPDATE grants SET last_day = ? WHERE id = ? AND last_day <> ?', today(), found.row.grant_id, today());
    return { grantId: found.row.grant_id, userId: found.row.user_id, vault: found.vault };
  }

  sweep(now = Date.now()) {
    this.#db.run('DELETE FROM tokens WHERE expires_at < ?', now);
    this.#db.run('DELETE FROM grants WHERE id NOT IN (SELECT grant_id FROM tokens)');
  }
}
