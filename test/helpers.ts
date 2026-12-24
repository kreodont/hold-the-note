import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { Db } from '../src/server/db.ts';
import { createApp, createInvite, type Asset } from '../src/server/app.ts';
import { accountFrom, context, derive, newId, randomToken, seal, sha256, type Account } from '../src/shared/crypto.ts';
import { formatSong, parseSong, splitWords } from '../src/shared/song.ts';

/** A small song as it is stored: `words` like "Сек-рет-но-е" gives one note per syllable. */
export const demoSong = (title: string, words = 'Сек-рет-но-е') => ({ text: formatSong(parseSong(`Название: ${title}\n[Куплет]\n${words}\n${splitWords(words).map((_, i) => ['C4', 'D4', 'E4', 'F4'][i % 4]).join(' ')}`).song!) });

export async function startServer(path = ':memory:', assets: Record<string, Asset> = {}, port = 0) {
  const db = new Db(path), logs: string[] = [];
  // The origin contains the port, so the app is created after the port is known.
  const { createServer } = await import('node:http');
  if (!port) port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as AddressInfo).port; s.close(() => done(p)); }); });
  const origin = `http://localhost:${port}`;
  const server = createApp({ db, origin, assets, log: l => logs.push(l) });
  await new Promise<void>(done => server.listen(port, '127.0.0.1', done));
  const call = async (method: string, route: string, auth?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(origin + route, { method, headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}) });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: (text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null) as any };
  };
  const join = async (label: string, owner = false): Promise<Account> => {
    const { token } = await createInvite(db, label, owner), account = await accountFrom(randomToken());
    const r = await call('POST', '/api/claim', undefined, { invite: token, auth: account.auth });
    if (r.status !== 200) throw Error('claim ' + r.status);
    return account;
  };
  const addSong = async (who: Account, song: { text: string }, id = newId()) => {
    const r = await call('PUT', `/api/songs/${id}`, who.auth, { base: 0, op: newId(), blob: await seal(who.vault, context.song(id), song) });
    if (r.status !== 200) throw Error('save ' + r.status);
    return id;
  };
  /** The consent page and the assistant's side of OAuth, without a browser. */
  const connect = async (who: Account) => {
    const redirect_uri = 'https://claude.ai/api/mcp/auth_callback';
    const reg = await call('POST', '/oauth/register', undefined, { client_name: 'Claude', redirect_uris: [redirect_uri] });
    const verifier = randomToken(), code = randomToken();
    const q = { client_id: reg.json.client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'), resource: origin + '/mcp' };
    const ok = await call('POST', '/api/oauth/approve', who.auth, { ...q, code_hash: await sha256(code), wrapped: await seal(await derive(code, 'wrap'), context.grant, { vault: who.vault }) });
    if (ok.status !== 200) throw Error('approve ' + ok.text);
    const form = { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: q.client_id, redirect_uri, resource: q.resource };
    return { q, form, tokens: (await token(form)).json as { access_token: string; refresh_token: string } };
  };
  const token = async (form: Record<string, string>) => {
    const res = await fetch(origin + '/oauth/token', { method: 'POST', body: new URLSearchParams(form) });
    return { status: res.status, json: await res.json() as any };
  };
  const tool = async (access: string, name: string, args: unknown = {}) => {
    const r = await call('POST', '/mcp', access, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return { status: r.status, text: r.json?.result?.content?.[0]?.text as string, isError: !!r.json?.result?.isError, data: r.json?.result?.structuredContent, raw: r.json };
  };
  return { db, origin, logs, call, join, addSong, connect, token, tool, port, stop: () => new Promise<void>(done => { server.closeAllConnections(); server.close(() => { db.close(); done(); }); }) };
}
export type TestServer = Awaited<ReturnType<typeof startServer>>;
