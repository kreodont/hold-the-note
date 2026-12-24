// The endpoint is written by hand to stay small, so it is checked with the official clients.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client as OldClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as OldTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { startServer, type TestServer } from './helpers.ts';
import { context, derive, open, randomToken, seal, sha256, type Account } from '../src/shared/crypto.ts';
import { ELOCHKA } from '../src/shared/elochka.ts';
import { splitWords } from '../src/shared/song.ts';
import { TOOLS } from '../src/server/mcp.ts';

let s: TestServer, me: Account, access: string;
before(async () => { s = await startServer(); me = await s.join('Участник 1'); access = (await s.connect(me)).tokens.access_token; });
after(() => s.stop());

/** What the consent page does, driven by the official client's own OAuth code. */
function provider() {
  let info: any, tokens: any, verifier = '', code = '';
  return {
    get code() { return code; },
    redirectUrl: 'http://localhost:3118/callback',
    clientMetadata: { client_name: 'Test client', redirect_uris: ['http://localhost/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' },
    clientInformation: () => info, saveClientInformation: (x: any) => { info = x; },
    tokens: () => tokens, saveTokens: (t: any) => { tokens = t; },
    codeVerifier: () => verifier, saveCodeVerifier: (v: string) => { verifier = v; },
    async redirectToAuthorization(url: URL) {
      const q = Object.fromEntries(url.searchParams); code = randomToken();
      const r = await s.call('POST', '/api/oauth/approve', me.auth, { ...q, code_hash: await sha256(code), wrapped: await seal(await derive(code, 'wrap'), context.grant, { vault: me.vault }) });
      assert.equal(r.status, 200, r.text);
    },
  };
}

test('official client 1.x: discovery, registration, sign-in, tools', async () => {
  const p = provider(), url = new URL(s.origin + '/mcp');
  const first = new OldTransport(url, { authProvider: p as any });
  await assert.rejects(new OldClient({ name: 't', version: '1' }).connect(first as any));
  await first.finishAuth(p.code);
  const client = new OldClient({ name: 't', version: '1' });
  await client.connect(new OldTransport(url, { authProvider: p as any }) as any);
  assert.equal((await client.listTools()).tools.length, TOOLS.length);
  const r = await client.callTool({ name: 'list_songs', arguments: {} });
  assert.ok(!r.isError);
  await client.close();
});
test('sign-in with a Client ID Metadata Document, the way Claude and ChatGPT prefer it', async () => {
  for (const [client_id, redirect_uri, name] of [['https://claude.ai/oauth/mcp-oauth-client-metadata', 'https://claude.ai/api/mcp/auth_callback', 'Claude'], ['https://chatgpt.com/oauth/client.json', 'https://chatgpt.com/connector_platform_oauth_redirect', 'ChatGPT'], ['https://claude.ai/oauth/claude-code-client-metadata', 'http://localhost:51234/callback', 'Claude Code']]) {
    const q = { client_id, redirect_uri, response_type: 'code', code_challenge_method: 'S256', code_challenge: await sha256('v'.repeat(43)), resource: s.origin + '/mcp' };
    assert.equal((await s.call('POST', '/api/oauth/check', undefined, q)).json.client, name);
    assert.equal((await s.call('POST', '/api/oauth/check', undefined, { ...q, redirect_uri: 'https://evil.example/cb' })).status, 400);
    const code = randomToken();
    await s.call('POST', '/api/oauth/approve', me.auth, { ...q, code_hash: await sha256(code), wrapped: await seal(await derive(code, 'wrap'), context.grant, { vault: me.vault }) });
    const t = await s.token({ grant_type: 'authorization_code', code, code_verifier: 'v'.repeat(43), client_id: client_id!, redirect_uri: redirect_uri! });
    assert.equal((await s.tool(t.json.access_token, 'list_songs')).isError, false, name);
  }
});
for (const mode of ['auto', 'legacy'] as const) test(`official client 2.x, ${mode} protocol`, async () => {
  const client = new Client({ name: 't', version: '1' }, { versionNegotiation: { mode } } as any);
  await client.connect(new StreamableHTTPClientTransport(new URL(s.origin + '/mcp'), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  assert.equal(client.getNegotiatedProtocolVersion(), mode === 'auto' ? '2026-07-28' : '2025-11-25');
  assert.equal((await client.listTools()).tools.length, TOOLS.length);
  const r: any = await client.callTool({ name: 'list_songs', arguments: {} });
  assert.deepEqual(r.structuredContent, { songs: [] });
  await client.close();
});

test('a song goes in, is read back identically, changed, shared and deleted', async () => {
  const added = await s.tool(access, 'add_song', { text: ELOCHKA });
  assert.equal(added.data.notes, 44);
  assert.equal((await s.tool(access, 'add_song', { text: ELOCHKA })).data.id, added.data.id, 'a repeated call does not make a duplicate');
  assert.equal((await s.tool(access, 'get_song', { id: added.data.id })).data.text, ELOCHKA);
  // The page sees exactly what the assistant saved.
  const row = (await s.call('GET', '/api/songs', me.auth)).json.songs[0];
  assert.deepEqual(await open(me.vault, context.song(row.id), row.blob), { text: ELOCHKA });

  const lower = ELOCHKA.replace('F major', 'F major\nСдвиг: -12');
  assert.equal((await s.tool(access, 'update_song', { id: added.data.id, text: lower })).isError, false);
  assert.equal((await s.tool(access, 'get_song', { id: added.data.id })).data.text, lower);

  const share = (await s.tool(access, 'share_song', { id: added.data.id })).data;
  const [id, key] = share.link.split('#s=')[1].split('.');
  const got = await s.call('GET', `/api/shares/${id}`, me.auth);
  assert.equal((await open<any>(key, context.share(id), got.json.blob)).text, lower);
  assert.match((await s.tool(access, 'list_shares')).data.shares[0].title, /Ёлочка/);
  await s.tool(access, 'revoke_share', { share_id: id });
  assert.equal((await s.call('GET', `/api/shares/${id}`, me.auth)).status, 404);
  assert.match((await s.tool(access, 'share_song', { id: added.data.id, group: 'Альты' })).text, /not in any group/);

  assert.equal((await s.tool(access, 'delete_song', { id: added.data.id })).isError, false);
  assert.deepEqual((await s.tool(access, 'list_songs')).data.songs, []);
});
test('mistakes come back as advice the model can use', async () => {
  const r = await s.tool(access, 'add_song', { text: 'Название: X\nЁ-лоч-ка\nH4 C4' });
  assert.ok(r.isError);
  assert.match(r.text, /Строка 3: не понимаю ноту «H4»/); assert.match(r.text, /3 слога и 2 ноты/);
  assert.ok((await s.tool(access, 'add_song', {})).isError);
  assert.match((await s.tool(access, 'get_song', { id: 'nope' })).text, /list_songs/);
});
test('the example in the tool description is itself correct', () => {
  const d = TOOLS.find(t => t.name === 'add_song')!.description, example = d.slice(d.indexOf('Example:') + 8, d.indexOf('Rules:'));
  const [, words, notes] = /\[Куплет\]\n(.*)\n(.*)/.exec(example)!;
  assert.equal(splitWords(words!).length, notes!.split(' ').length);
});
test('protocol edges', async () => {
  const post = (body: unknown, headers = {}) => s.call('POST', '/mcp', access, body, headers);
  assert.equal((await post({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  assert.equal((await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).status, 400);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'drop' } })).json.error.code, -32602);
  const bad = await post({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'mcp-protocol-version': '1900-01-01' });
  assert.equal(bad.status, 400); assert.equal(bad.json.error.code, -32022);
  const _meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' };
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/call' })).json.error.code, -32020);
  assert.equal((await post({ jsonrpc: '2.0', id: 1, method: 'nope', params: { _meta } }, { 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'nope' })).status, 404);
  const anon = await s.call('POST', '/mcp', undefined, {});
  assert.match(anon.headers.get('www-authenticate')!, /resource_metadata="http:\/\/localhost:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
});
