import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { Db } from './db.ts';
import { Library, QUOTA } from './library.ts';
import { Limiter, Refusal, field, readBody, readJson, sendJson } from './http.ts';
import { OAuth, OAuthError, today } from './oauth.ts';
import { Mcp } from './mcp.ts';
import { newId, randomToken, sha256 } from '../shared/crypto.ts';
import { ELOCHKA } from '../shared/elochka.ts';

export type Asset = { type: string; body: Buffer };
export type Options = { db: Db; origin: string; assets: Record<string, Asset>; assistantHosts?: string[]; log?: (line: string) => void };
export const ASSISTANT_HOSTS = ['claude.ai', 'claude.com', 'chatgpt.com'];
const DAY = 24 * 3600_000, INVITE_LIFE = 14 * DAY;
/** How many people one choir link lets in. A new link starts the count again. */
export const CHOIR_LIMIT = 200;

type User = { id: number; label: string; is_owner: number; disabled_at: number | null; last_day: string };
type Call = { req: IncomingMessage; res: ServerResponse; ip: string; url: URL; args: string[] };
type Handler = (c: Call) => Promise<void> | void;

const CHOIR_MARK = 'choir:';

export async function createInvite(db: Db, label: string, owner = false) {
  const id = newId(), token = randomToken(), now = Date.now();
  db.run('INSERT INTO invites VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)', id, await sha256(token), label, owner ? 1 : 0, now, now + INVITE_LIFE);
  return { id, token };
}

export function createApp({ db, origin, assets, assistantHosts = ASSISTANT_HOSTS, log = () => {} }: Options): Server {
  const library = new Library(db), oauth = new OAuth(db, origin, assistantHosts), mcp = new Mcp(library, origin);
  // One choir rehearsing on one Wi-Fi shares an address, hence the generous per-address numbers.
  const perAddress = new Limiter(1500), perUser = new Limiter(300), strangers = new Limiter(120), claims = new Limiter(60);
  // New libraries through the choir link: a whole rehearsal at once, then slowly.
  const newcomers = new Limiter(2, 80);
  const etags = new Map(Object.entries(assets).map(([k, a]) => [k, `"${createHash('sha256').update(a.body).digest('base64url').slice(0, 22)}"`]));
  const SECURITY = {
    'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'permissions-policy': 'microphone=(self), camera=(), geolocation=()',
    'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY',
    // No cross-origin-opener-policy: assistants open the consent page as a popup and wait for it.
    'cross-origin-resource-policy': 'same-origin',
    'x-robots-tag': 'noindex, nofollow, noarchive',
  };

  const page = (name: string): Handler => ({ req, res }) => {
    const a = assets[name];
    if (!a) throw new Refusal(404, 'not_found');
    const headers = { etag: etags.get(name)!, 'cache-control': 'no-cache', 'content-type': a.type };
    if (req.headers['if-none-match'] === headers.etag) { res.writeHead(304, headers).end(); return; }
    res.writeHead(200, { ...headers, 'content-length': a.body.length });
    res.end(req.method === 'HEAD' ? undefined : a.body);
  };

  async function userOf(c: Call): Promise<User> {
    const raw = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(c.req.headers.authorization ?? '')?.[1];
    const user = raw && db.get<User>('SELECT * FROM users WHERE auth_hash = ?', await sha256(raw));
    if (!user) { strangers.take(c.ip); throw new Refusal(401, 'unknown_key'); }
    if (user.disabled_at) throw new Refusal(403, 'access_withdrawn');
    perUser.take(String(user.id));
    if (user.last_day !== today()) db.run('UPDATE users SET last_day = ? WHERE id = ?', today(), user.id);
    return user;
  }
  const signedIn = (work: (user: User, c: Call) => Promise<unknown> | unknown): Handler => async c => {
    const out = await work(await userOf(c), c);
    sendJson(c.res, out === undefined ? 204 : 200, out);
  };
  const ownerOnly = (work: (c: Call, user: User) => Promise<unknown> | unknown) => signedIn((user, c) => {
    if (!user.is_owner) throw new Refusal(403, 'owner_only');
    return work(c, user);
  });
  const found = (ok: unknown) => { if (!ok) throw new Refusal(404, 'not_found'); };
  const groupOf = (user: User, id: string, mustOwn = false) => {
    const g = db.get<{ id: string; user_id: number; info: string }>('SELECT g.* FROM groups g JOIN members m ON m.group_id = g.id WHERE g.id = ? AND m.user_id = ?', field.id(id), user.id);
    if (!g) throw new Refusal(404, 'not_found');
    if (mustOwn && g.user_id !== user.id) throw new Refusal(403, 'not_yours');
    return g;
  };
  const JOIN = async (id: string, join: unknown) => {
    const g = db.get<{ info: string }>('SELECT g.info FROM groups g JOIN users u ON u.id = g.user_id WHERE g.id = ? AND g.join_hash = ? AND u.disabled_at IS NULL', field.id(id), await sha256(field.token(join)));
    if (!g) throw new Refusal(404, 'not_found');
    return g;
  };
  const oauthJson = async (c: Call, work: () => Promise<unknown> | unknown, status = 200) => {
    try { sendJson(c.res, status, await work()); } catch (e) {
      if (!(e instanceof OAuthError)) throw e;
      sendJson(c.res, e.status, { error: e.code, error_description: e.message });
    }
  };
  const SONG = 400 * 1024, SMALL = 32 * 1024;

  const routes: [string, RegExp, string, Handler][] = [
    ['GET', /^\/$/, '/', page('index.html')],
    ['GET', /^\/oauth\/authorize$/, '/oauth/authorize', page('index.html')],
    ['GET', /^\/(app\.js|app\.css|icon\.png|icon\.svg|sounds\/(?:piano\.mp3|choir\.mp3|LICENSE\.txt))$/, '/asset', c => page(c.args[0]!)(c)],
    ['GET', /^\/health$/, '/health', ({ res }) => { db.get('SELECT 1'); sendJson(res, 200, { ok: true }); }],

    ['POST', /^\/api\/claim$/, '/api/claim', async c => {
      claims.take(c.ip);
      const b = await readJson(c.req, SMALL), tokenHash = await sha256(field.token(b.invite)), authHash = await sha256(field.token(b.auth));
      const out = db.transaction(() => {
        const inv = db.get<{ id: string; label: string; is_owner: number; expires_at: number; revoked_at: number | null; user_id: number | null }>('SELECT * FROM invites WHERE token_hash = ?', tokenHash);
        if (!inv || inv.revoked_at) throw new Refusal(404, 'invite_unknown');
        if (inv.user_id) {
          // The answer to the first attempt was lost: the same key may ask again.
          if (db.get('SELECT 1 x FROM users WHERE id = ? AND auth_hash = ?', inv.user_id, authHash)) return { label: inv.label, owner: !!inv.is_owner };
          throw new Refusal(409, 'invite_used');
        }
        if (inv.expires_at < Date.now()) throw new Refusal(410, 'invite_expired');
        if (db.get('SELECT 1 x FROM users WHERE auth_hash = ?', authHash)) throw new Refusal(409, 'already_member');
        db.run('INSERT INTO users (auth_hash, label, is_owner, created_at, last_day) VALUES (?, ?, ?, ?, ?)', authHash, inv.label, inv.is_owner, Date.now(), today());
        const { id } = db.get<{ id: number }>('SELECT id FROM users WHERE auth_hash = ?', authHash)!;
        db.run('UPDATE invites SET user_id = ? WHERE id = ?', id, inv.id);
        return { label: inv.label, owner: !!inv.is_owner };
      });
      sendJson(c.res, 200, out);
    }],
    ['POST', /^\/api\/choir\/join$/, '/api/choir/join', async c => {
      claims.take(c.ip);
      const b = await readJson(c.req, SMALL), tokenHash = await sha256(field.token(b.choir)), authHash = await sha256(field.token(b.auth)), label = field.label(b.label);
      const out = db.transaction(() => {
        // A second tap, or a repeat after a lost answer: the same key gets the same library.
        const known = db.get<User>('SELECT * FROM users WHERE auth_hash = ?', authHash);
        if (known?.disabled_at) throw new Refusal(403, 'access_withdrawn');
        if (known) return { label: known.label, owner: !!known.is_owner };
        const link = db.get<{ used: number }>('SELECT used FROM choir WHERE token_hash = ?', tokenHash);
        if (!link) throw new Refusal(404, 'choir_closed');
        if (link.used >= CHOIR_LIMIT) throw new Refusal(409, 'choir_full');
        newcomers.take(c.ip);
        const now = Date.now(), invite = newId();
        db.run('INSERT INTO users (auth_hash, label, is_owner, created_at, last_day) VALUES (?, ?, 0, ?, ?)', authHash, label, now, today());
        const { id } = db.get<{ id: number }>('SELECT id FROM users WHERE auth_hash = ?', authHash)!;
        // An invitation already used, so that the owner sees and withdraws everybody in one way. No token hashes to this.
        db.run('INSERT INTO invites VALUES (?, ?, ?, 0, ?, ?, NULL, ?)', invite, CHOIR_MARK + invite, label, now, now, id);
        db.run('UPDATE choir SET used = used + 1');
        return { label, owner: false };
      });
      sendJson(c.res, 200, out);
    }],
    ['PUT', /^\/api\/choir$/, '/api/choir', ownerOnly(async c => {
      const b = await readJson(c.req, SMALL);
      db.run('INSERT OR REPLACE INTO choir VALUES (1, ?, ?, ?, 0)', field.token(b.token_hash), field.blob(b.sealed, 8192), Date.now());
    })],
    ['DELETE', /^\/api\/choir$/, '/api/choir', ownerOnly(() => { db.run('DELETE FROM choir'); })],
    ['GET', /^\/api\/common$/, '/api/common', signedIn(() => ({ songs: [{ id: 'elochka', text: ELOCHKA.replace(/^Темп:.*\n/m, ''), full: ELOCHKA }] }))], // a page opened before songs had a tempo cannot read that line
    ['GET', /^\/api\/me$/, '/api/me', signedIn(u => ({ label: u.label, owner: !!u.is_owner }))],
    ['POST', /^\/api\/rotate$/, '/api/rotate', signedIn(async (u, c) => {
      // New key: everything sealed with the old one is replaced in a single step, or nothing is.
      const b = await readJson(c.req, 4 * 1024 * 1024), authHash = await sha256(field.token(b.auth));
      const songs = field.list(b.songs, QUOTA.songs).map(s => ({ id: field.id(s.id), version: field.integer(s.version), blob: field.blob(s.blob) }));
      const shares = field.list(b.shares, QUOTA.shares).map(s => ({ id: field.id(s.id), note: field.blob(s.note) }));
      const groups = field.list(b.groups, 1000).map(g => ({ id: field.id(g.id), key: field.blob(g.group_key) }));
      const choir = b.choir === undefined ? null : field.list([b.choir], 1).map(x => ({ sealed: field.blob(x.sealed, 8192), at: field.integer(x.created_at) }))[0]!;
      db.transaction(() => {
        const n = (sql: string) => db.get<{ n: number }>(sql, u.id)!.n;
        const same = songs.length === n('SELECT count(*) n FROM songs WHERE user_id = ?') && shares.length === n('SELECT count(*) n FROM shares WHERE user_id = ?') && groups.length === n('SELECT count(*) n FROM members WHERE user_id = ?');
        const done = same && songs.every(s => db.run('UPDATE songs SET blob = ?, version = version + 1 WHERE user_id = ? AND id = ? AND version = ?', s.blob, u.id, s.id, s.version))
          && shares.every(s => db.run('UPDATE shares SET note = ? WHERE user_id = ? AND id = ?', s.note, u.id, s.id))
          && groups.every(g => db.run('UPDATE members SET group_key = ? WHERE user_id = ? AND group_id = ?', g.key, u.id, g.id));
        if (!done) throw new Refusal(409, 'changed_elsewhere');
        if (choir && u.is_owner) db.run('UPDATE choir SET sealed = ? WHERE created_at = ?', choir.sealed, choir.at);
        db.run('UPDATE users SET auth_hash = ? WHERE id = ?', authHash, u.id);
        db.run('DELETE FROM grants WHERE user_id = ?', u.id);
      });
    })],

    ['GET', /^\/api\/songs$/, '/api/songs', signedIn(u => ({ songs: library.songs(u.id) }))],
    ['PUT', /^\/api\/songs\/([^/]+)$/, '/api/songs/:id', signedIn(async (u, c) => {
      const b = await readJson(c.req, SONG);
      return library.save(u.id, field.id(c.args[0]), field.integer(b.base), field.id(b.op), field.blob(b.blob), Array.isArray(b.tried) ? b.tried.slice(0, 20).map(field.id) : []);
    })],
    ['DELETE', /^\/api\/songs\/([^/]+)$/, '/api/songs/:id', signedIn((u, c) => { library.remove(u.id, field.id(c.args[0])); })],

    ['GET', /^\/api\/shares$/, '/api/shares', signedIn(u => ({ shares: library.shares(u.id) }))],
    ['POST', /^\/api\/shares$/, '/api/shares', signedIn(async (u, c) => {
      const b = await readJson(c.req, SONG);
      library.addShare(u.id, field.id(b.id), field.blob(b.blob), field.blob(b.note, 8192));
    })],
    ['GET', /^\/api\/shares\/([^/]+)$/, '/api/shares/:id', signedIn((_, c) => { const s = library.openShare(field.id(c.args[0])); found(s); return s; })],
    ['DELETE', /^\/api\/shares\/([^/]+)$/, '/api/shares/:id', signedIn((u, c) => { library.removeShare(u.id, field.id(c.args[0])); })],

    ['GET', /^\/api\/groups$/, '/api/groups', signedIn(u => ({
      groups: library.groupKeys(u.id).map(g => ({
        ...g,
        owner: !!db.get('SELECT 1 x FROM groups WHERE id = ? AND user_id = ?', g.id, u.id),
        members: db.all('SELECT m.id, m.name, (m.user_id = ?) me FROM members m JOIN users x ON x.id = m.user_id WHERE m.group_id = ? AND x.disabled_at IS NULL ORDER BY m.joined_at', u.id, g.id),
        songs: library.groupSongs(u.id, g.id),
      })),
    }))],
    ['POST', /^\/api\/groups$/, '/api/groups', signedIn(async (u, c) => {
      const b = await readJson(c.req, SMALL), id = field.id(b.id), joinHash = await sha256(field.token(b.join));
      const info = field.blob(b.info, 8192), key = field.blob(b.group_key, 8192), name = field.blob(b.name, 8192), member = field.id(b.member);
      db.transaction(() => {
        const now = db.get<{ user_id: number }>('SELECT user_id FROM groups WHERE id = ?', id);
        if (now?.user_id === u.id) return;
        if (now) throw new Refusal(409, 'bad_id');
        if (db.get<{ n: number }>('SELECT count(*) n FROM groups WHERE user_id = ?', u.id)!.n >= QUOTA.groups) throw new Refusal(409, 'too_many_groups');
        db.run('INSERT INTO groups VALUES (?, ?, ?, ?, ?)', id, u.id, info, joinHash, Date.now());
        db.run('INSERT INTO members VALUES (?, ?, ?, ?, ?, ?)', id, u.id, member, key, name, Date.now());
      });
    })],
    ['POST', /^\/api\/groups\/([^/]+)\/look$/, '/api/groups/:id/look', signedIn(async (u, c) => {
      const b = await readJson(c.req, SMALL), g = await JOIN(c.args[0]!, b.join);
      return { info: g.info, member: library.isMember(u.id, c.args[0]!) };
    })],
    ['POST', /^\/api\/groups\/([^/]+)\/join$/, '/api/groups/:id/join', signedIn(async (u, c) => {
      const b = await readJson(c.req, SMALL), id = field.id(c.args[0]);
      const key = field.blob(b.group_key, 8192), name = field.blob(b.name, 8192), member = field.id(b.member);
      await JOIN(id, b.join);
      db.transaction(() => {
        if (db.get<{ n: number }>('SELECT count(*) n FROM members WHERE group_id = ?', id)!.n >= QUOTA.members) throw new Refusal(409, 'group_full');
        db.run('INSERT OR IGNORE INTO members VALUES (?, ?, ?, ?, ?, ?)', id, u.id, member, key, name, Date.now());
      });
    })],
    ['POST', /^\/api\/groups\/([^/]+)\/link$/, '/api/groups/:id/link', signedIn(async (u, c) => {
      const b = await readJson(c.req, SMALL), joinHash = await sha256(field.token(b.join)), key = field.blob(b.group_key, 8192);
      const g = groupOf(u, c.args[0]!, true), out = b.remove === undefined ? null : field.id(b.remove);
      db.transaction(() => {
        db.run('UPDATE groups SET join_hash = ? WHERE id = ?', joinHash, g.id);
        db.run('UPDATE members SET group_key = ? WHERE group_id = ? AND user_id = ?', key, g.id, u.id);
        if (out) db.run('DELETE FROM members WHERE group_id = ? AND id = ? AND user_id <> ?', g.id, out, u.id);
      });
    })],
    ['DELETE', /^\/api\/groups\/([^/]+)$/, '/api/groups/:id', signedIn((u, c) => {
      const g = groupOf(u, c.args[0]!);
      if (g.user_id === u.id) db.run('DELETE FROM groups WHERE id = ?', g.id);
      else db.run('DELETE FROM members WHERE group_id = ? AND user_id = ?', g.id, u.id);
    })],
    ['PUT', /^\/api\/groups\/([^/]+)\/songs\/([^/]+)$/, '/api/groups/:id/songs/:id', signedIn(async (u, c) => {
      const b = await readJson(c.req, SONG);
      library.putGroupSong(u.id, field.id(c.args[0]), field.id(c.args[1]), field.blob(b.blob));
    })],
    ['DELETE', /^\/api\/groups\/([^/]+)\/songs\/([^/]+)$/, '/api/groups/:id/songs/:id', signedIn((u, c) => {
      const g = groupOf(u, c.args[0]!);
      found(db.run('DELETE FROM group_songs WHERE group_id = ? AND id = ? AND (user_id = ? OR ? = ?)', g.id, field.id(c.args[1]), u.id, g.user_id, u.id));
    })],

    ['GET', /^\/api\/assistants$/, '/api/assistants', signedIn(u => ({ url: oauth.resource, assistants: db.all('SELECT id, client, created_at, last_day FROM grants WHERE user_id = ? ORDER BY created_at', u.id) }))],
    ['DELETE', /^\/api\/assistants\/([^/]+)$/, '/api/assistants/:id', signedIn((u, c) => { db.run('DELETE FROM grants WHERE id = ? AND user_id = ?', field.id(c.args[0]), u.id); })],
    ['POST', /^\/api\/assistants$/, '/api/assistants', signedIn(async (u, c) => {
      const b = await readJson(c.req, SMALL);
      oauth.addKey(u.id, field.token(b.key_hash), field.blob(b.wrapped, 8192));
    })],
    ['POST', /^\/api\/oauth\/check$/, '/api/oauth/check', async c => {
      strangers.take(c.ip);
      const b = await readJson(c.req, SMALL);
      await oauthJson(c, () => { const { client, host } = oauth.check(b); return { client, host, issuer: origin }; });
    }],
    ['POST', /^\/api\/oauth\/approve$/, '/api/oauth/approve', async c => {
      const u = await userOf(c), b = await readJson(c.req, SMALL);
      await oauthJson(c, () => { oauth.approve(u.id, b, field.token(b.code_hash), field.blob(b.wrapped, 8192)); return { ok: true }; });
    }],

    ['GET', /^\/api\/people$/, '/api/people', ownerOnly((_, me) => ({
      choir: db.get('SELECT sealed, created_at, used, ? "limit" FROM choir', CHOIR_LIMIT) ?? null,
      people: db.all<{ id: string; label: string; created_at: number; expires_at: number; revoked_at: number | null; user_id: number | null; joined_at: number | null; last_day: string | null }>(
        'SELECT i.id, i.label, i.created_at, i.expires_at, i.revoked_at, i.user_id, u.created_at joined_at, u.last_day FROM invites i LEFT JOIN users u ON u.id = i.user_id ORDER BY i.created_at DESC',
      ).map(({ user_id, expires_at, revoked_at, ...p }) => ({ ...p, me: user_id === me.id, state: revoked_at ? 'withdrawn' : user_id ? 'active' : expires_at < Date.now() ? 'expired' : 'waiting' })),
    }))],
    ['POST', /^\/api\/people$/, '/api/people', ownerOnly(async c => {
      const label = field.label((await readJson(c.req, SMALL)).label);
      if (db.get<{ n: number }>('SELECT count(*) n FROM invites WHERE token_hash NOT LIKE ?', CHOIR_MARK + '%')!.n >= 500) throw new Refusal(409, 'too_many_people');
      const { id, token } = await createInvite(db, label);
      return { id, link: `${origin}/#i=${token}` };
    })],
    ['POST', /^\/api\/people\/([^/]+)\/withdraw$/, '/api/people/:id/withdraw', ownerOnly((c, me) => {
      const id = field.id(c.args[0]), inv = db.get<{ user_id: number | null }>('SELECT user_id FROM invites WHERE id = ?', id), now = Date.now();
      if (!inv) throw new Refusal(404, 'not_found');
      if (inv.user_id === me.id) throw new Refusal(409, 'this_is_you');
      db.transaction(() => {
        db.run('UPDATE invites SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', now, id);
        if (!inv.user_id) return;
        db.run('UPDATE users SET disabled_at = ? WHERE id = ? AND disabled_at IS NULL', now, inv.user_id);
        db.run('DELETE FROM grants WHERE user_id = ?', inv.user_id);
      });
    })],

    ['GET', /^\/\.well-known\/oauth-protected-resource(?:\/mcp)?$/, '/.well-known', ({ res }) => sendJson(res, 200, oauth.resourceMetadata())],
    ['GET', /^\/\.well-known\/oauth-authorization-server(?:\/mcp)?$/, '/.well-known', ({ res }) => sendJson(res, 200, oauth.serverMetadata())],
    ['POST', /^\/oauth\/register$/, '/oauth/register', async c => { const b = await readJson(c.req, SMALL); await oauthJson(c, () => oauth.register(b), 201); }],
    ['POST', /^\/oauth\/token$/, '/oauth/token', async c => {
      if (!/^application\/x-www-form-urlencoded\b/i.test(c.req.headers['content-type'] ?? '')) throw new Refusal(415, 'form_expected');
      const form = new URLSearchParams(await readBody(c.req, SMALL));
      await oauthJson(c, () => oauth.token(form));
    }],
    ['POST', /^\/mcp$/, '/mcp', async c => {
      const grant = await oauth.authenticate(c.req.headers.authorization);
      if (!grant) {
        const sent = c.req.headers.authorization !== undefined;
        sendJson(c.res, 401, { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Sign in to the trainer first' } }, { 'www-authenticate': oauth.challenge() + (sent ? ', error="invalid_token"' : '') });
        return;
      }
      perUser.take('mcp' + grant.userId);
      const { status, body } = await mcp.handle(grant, c.req.headers, await readJson(c.req, SONG));
      sendJson(c.res, status, body);
    }],
  ];

  const server = createServer({ maxHeaderSize: 32 * 1024, requestTimeout: 60_000, headersTimeout: 15_000, keepAliveTimeout: 30_000 }, async (req, res) => {
    const started = performance.now();
    let route = '-', failure = '';
    for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
    try {
      const url = new URL(req.url ?? '/', origin), peer = req.socket.remoteAddress ?? '';
      const forwarded = req.headers['x-real-ip'];
      const ip = /^(::ffff:)?127\.|^::1$/.test(peer) && typeof forwarded === 'string' ? forwarded : peer;
      perAddress.take(ip);
      const from = req.headers.origin;
      if (from !== undefined && from !== origin) throw new Refusal(403, 'foreign_origin');
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      const matches = routes.filter(r => r[1].test(url.pathname));
      const hit = matches.find(r => r[0] === method);
      if (!hit) throw matches.length ? new Refusal(405, 'method_not_allowed') : new Refusal(404, 'not_found');
      route = hit[2];
      await hit[3]({ req, res, ip, url, args: hit[1].exec(url.pathname)!.slice(1) });
    } catch (e) {
      // Only our own codes and error class names are logged: messages may quote what a person sent.
      failure = e instanceof Refusal ? e.code : `crash:${(e as Error)?.name ?? 'unknown'}${typeof (e as { errcode?: unknown })?.errcode === 'number' ? ':' + (e as { errcode: number }).errcode : ''}`;
      if (!res.headersSent) sendJson(res, e instanceof Refusal ? e.status : 500, { error: e instanceof Refusal ? e.code : 'server_error' }, e instanceof Refusal && e.status === 429 ? { 'retry-after': '20' } : {});
      else res.destroy();
      if (!req.complete) req.resume();
    } finally {
      log(JSON.stringify({ at: new Date().toISOString(), method: req.method, route, status: res.statusCode, ms: Math.round(performance.now() - started), ...(failure ? { failure } : {}) }));
    }
  });
  return server;
}
