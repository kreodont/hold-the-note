import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { demoSong, startServer, type TestServer } from './helpers.ts';
import { accountFrom, context, derive, newId, open, randomToken, seal, sha256, type Account } from '../src/shared/crypto.ts';
import { createInvite } from '../src/server/app.ts';

let s: TestServer, owner: Account;
before(async () => { s = await startServer(); owner = await s.join('Владелец', true); });
after(() => s.stop());

test('an invitation works once, but survives a lost answer', async () => {
  const link = (await s.call('POST', '/api/people', owner.auth, { label: 'Участник 1' })).json.link as string;
  assert.ok(link.startsWith(s.origin + '/#i='), 'the secret is after #, so it never reaches the server log');
  const invite = link.split('=')[1]!, me = await accountFrom(randomToken()), other = await accountFrom(randomToken());
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite, auth: me.auth })).status, 200);
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite, auth: me.auth })).status, 200);
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite, auth: other.auth })).json.error, 'invite_used');
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite: randomToken(), auth: other.auth })).status, 404);
});
test('withdrawn before and after use, expired', async () => {
  const make = async (label: string) => (await s.call('POST', '/api/people', owner.auth, { label })).json as { id: string; link: string };
  const claim = (link: string, auth: string) => s.call('POST', '/api/claim', undefined, { invite: link.split('=')[1], auth });
  const unused = await make('Участник 2'), used = await make('Участник 2а'), me = await accountFrom(randomToken());
  await s.call('POST', `/api/people/${unused.id}/withdraw`, owner.auth);
  assert.equal((await claim(unused.link, me.auth)).status, 404);
  assert.equal((await claim(used.link, me.auth)).status, 200);
  const { tokens } = await s.connect(me);
  await s.call('POST', `/api/people/${used.id}/withdraw`, owner.auth);
  assert.equal((await s.call('GET', '/api/songs', me.auth)).json.error, 'access_withdrawn');
  assert.equal((await claim(used.link, me.auth)).status, 404);
  assert.equal((await s.call('POST', '/mcp', tokens.access_token, {})).status, 401);
  const self = (await s.call('GET', '/api/people', owner.auth)).json.people.find((x: any) => x.me);
  assert.equal((await s.call('POST', `/api/people/${self.id}/withdraw`, owner.auth)).status, 409, 'the owner cannot lock themselves out');
  const old = await createInvite(s.db, 'Поздно');
  s.db.run('UPDATE invites SET expires_at = 1 WHERE id = ?', old.id);
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite: old.token, auth: randomToken() })).status, 410);
});
test('two devices racing for one invitation: exactly one gets in', async () => {
  const { token } = await createInvite(s.db, 'Гонка');
  const r = await Promise.all(Array.from({ length: 6 }, () => s.call('POST', '/api/claim', undefined, { invite: token, auth: randomToken() })));
  assert.equal(r.filter(x => x.status === 200).length, 1);
});
test('a save repeated after a broken connection is stored once', async () => {
  const me = await s.join('Участник 3'), id = newId(), op = newId(), blob = await seal(me.vault, context.song(id), demoSong('А'));
  const put = (base: number, o: string) => s.call('PUT', `/api/songs/${id}`, me.auth, { base, op: o, blob });
  assert.equal((await put(0, op)).json.version, 1);
  assert.equal((await put(0, op)).json.version, 1);
  assert.equal((await put(0, newId())).status, 409, 'an edit based on an old version does not overwrite');
  assert.equal((await put(1, newId())).json.version, 2);
});
test('an edit made after a save whose answer was lost is not taken for a conflict', async () => {
  const me = await s.join('Участник 3а'), id = newId(), lost = newId(), blob = await seal(me.vault, context.song(id), demoSong('А'));
  const put = (body: object) => s.call('PUT', `/api/songs/${id}`, me.auth, { blob, ...body });
  await put({ base: 0, op: lost });
  assert.equal((await put({ base: 0, op: newId() })).status, 409);
  assert.equal((await put({ base: 0, op: newId(), tried: [lost] })).json.version, 2);
});
test('half a request saves nothing', async () => {
  const me = await s.join('Участник 4'), { connect } = await import('node:net');
  await new Promise<void>(done => {
    const c = connect(s.port, '127.0.0.1', () => { c.write(`PUT /api/songs/${newId()} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${me.auth}\r\nContent-Type: application/json\r\nContent-Length: 5000\r\n\r\n{"base":0,"blob":"AQ`); setTimeout(() => c.destroy(), 50); });
    c.on('close', () => setTimeout(done, 50));
  });
  assert.deepEqual((await s.call('GET', '/api/songs', me.auth)).json.songs, []);
  assert.equal((await s.call('GET', '/health')).status, 200);
});
test('changing the key moves everything at once and cuts the old key off', async () => {
  const me = await s.join('Участник 5'), next = await accountFrom(randomToken()), id = await s.addSong(me, demoSong('Моя'));
  const { tokens } = await s.connect(me);
  const blob = await seal(next.vault, context.song(id), demoSong('Моя'));
  const rotate = (songs: unknown[]) => s.call('POST', '/api/rotate', me.auth, { auth: next.auth, songs, shares: [], groups: [] });
  assert.equal((await rotate([])).status, 409, 'a forgotten song stops the change');
  assert.equal((await rotate([{ id, version: 9, blob }])).status, 409);
  assert.equal((await s.call('GET', '/api/me', me.auth)).status, 200, 'a refused change leaves the old key working');
  assert.equal((await rotate([{ id, version: 1, blob }])).status, 204);
  assert.equal((await s.call('GET', '/api/me', me.auth)).status, 401);
  assert.equal((await s.call('POST', '/mcp', tokens.access_token, {})).status, 401, 'assistants must be connected again');
  const got = (await s.call('GET', '/api/songs', next.auth)).json.songs[0];
  assert.equal((await open<any>(next.vault, context.song(id), got.blob)).text, demoSong('Моя').text);
});
test('guessing is slowed down', async () => {
  const t = await startServer();
  let status = 0, tries = 0;
  while (status !== 429 && tries < 400) { status = (await t.call('GET', '/api/me', randomToken())).status; tries++; }
  assert.ok(tries > 60 && tries < 200, String(tries));
  await t.stop();
});
test('oversized bodies and wrong methods are refused', async () => {
  const me = await s.join('Участник 7');
  assert.equal((await s.call('PUT', `/api/songs/${newId()}`, me.auth, { blob: 'A'.repeat(500_000) })).status, 413);
  assert.equal((await s.call('GET', '/mcp')).status, 405);
  assert.equal((await s.call('GET', '/api/nothing')).status, 404);
  assert.equal((await s.call('GET', '/../../etc/passwd')).status, 404);
});

test('OAuth: refuses foreign addresses, forged clients, wrong proofs and reused codes', async () => {
  const me = await s.join('Участник 8');
  for (const uri of ['https://evil.example/cb', 'http://claude.ai/cb', 'https://claude.ai.evil.example/cb', 'https://claude.ai:444/cb', 'https://x@claude.ai/cb', 'javascript:alert(1)', 'https://claude.ai/cb#x']) {
    assert.equal((await s.call('POST', '/oauth/register', undefined, { redirect_uris: [uri] })).status, 400, uri);
  }
  const { q, form } = await s.connect(me);
  assert.equal((await s.token(form)).json.error, 'invalid_grant', 'the code was already used');
  assert.equal((await s.call('GET', '/api/assistants', me.auth)).json.assistants.length, 0, 'code reuse cancels the connection');
  const check = (over: object) => s.call('POST', '/api/oauth/check', undefined, { ...q, ...over });
  assert.equal((await check({})).json.host, 'claude.ai');
  assert.equal((await check({ redirect_uri: 'https://claude.ai/other' })).status, 400);
  assert.equal((await check({ client_id: q.client_id.slice(0, -2) + 'xx' })).status, 401);
  assert.equal((await check({ code_challenge_method: 'plain' })).status, 400);
  assert.equal((await check({ resource: 'https://other.example/mcp' })).json.error, 'invalid_target');

  const code = randomToken();
  await s.call('POST', '/api/oauth/approve', me.auth, { ...q, code_hash: await sha256(code), wrapped: await seal(await derive(code, 'wrap'), context.grant, { vault: me.vault }) });
  assert.equal((await s.token({ ...form, code, code_verifier: randomToken() })).json.error, 'invalid_grant');
  assert.equal((await s.token({ ...form, code, client_id: 'x' })).json.error, 'invalid_grant');
});
test('OAuth: refresh rotates, forgives a lost answer, punishes later reuse', async () => {
  const me = await s.join('Участник 9'), { tokens } = await s.connect(me);
  const refresh = (t: string) => s.token({ grant_type: 'refresh_token', refresh_token: t });
  const one = await refresh(tokens.refresh_token), again = await refresh(tokens.refresh_token);
  assert.equal(one.status, 200); assert.equal(again.status, 200);
  assert.equal((await s.tool(again.json.access_token, 'list_songs')).isError, false);
  s.db.run("UPDATE tokens SET used_at = used_at - 120000 WHERE used_at IS NOT NULL AND kind = 'refresh'");
  assert.equal((await refresh(tokens.refresh_token)).json.error, 'invalid_grant');
  assert.equal((await s.call('POST', '/mcp', one.json.access_token, {})).status, 401);
});

test('a library has a size limit, which keeps the server small', async () => {
  const me = await s.join('Участник 9'), blob = 'AQ' + 'A'.repeat(179_998);
  const results: number[] = [];
  for (let i = 0; i < 7; i++) results.push((await s.call('PUT', `/api/songs/${newId()}`, me.auth, { base: 0, op: newId(), blob })).status);
  assert.deepEqual(results, [...Array(5).fill(200), 409, 409]);
});
