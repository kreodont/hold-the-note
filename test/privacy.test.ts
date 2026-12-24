// Attempts to reach somebody else's song by every road we could think of.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { demoSong, startServer, type TestServer } from './helpers.ts';
import { CannotOpen, accountFrom, context, derive, newId, open, randomToken, seal, sha256, type Account } from '../src/shared/crypto.ts';

const dir = mkdtempSync(join(tmpdir(), 'htn-'));
let s: TestServer, owner: Account, a: Account, b: Account, songA: string;
const TITLE = 'Песня-первого-участника', WORDS = 'не-по-ка-зы-вать';
const secretsOf = (x: Account) => [x.secret, x.vault, x.auth];
before(async () => {
  s = await startServer(join(dir, 'main.db'));
  owner = await s.join('Владелец', true); a = await s.join('Участник 1'); b = await s.join('Участник 2');
  songA = await s.addSong(a, demoSong(TITLE, WORDS));
});
after(async () => { await s.stop(); rmSync(dir, { recursive: true }); });

test('another person cannot read, overwrite or delete a song by its id', async () => {
  assert.deepEqual((await s.call('GET', '/api/songs', b.auth)).json.songs, []);
  assert.equal((await s.call('GET', `/api/songs/${songA}`, b.auth)).status, 405);
  // Writing to the same id creates B's own record and never touches A's.
  await s.addSong(b, demoSong('Песня второго'), songA);
  await s.call('DELETE', `/api/songs/${songA}`, b.auth);
  const mine = (await s.call('GET', '/api/songs', a.auth)).json.songs;
  assert.equal(mine.length, 1);
  assert.equal((await open<any>(a.vault, context.song(songA), mine[0].blob)).text, demoSong(TITLE, WORDS).text);
});
test('the owner of the server sees people, not songs', async () => {
  const people = await s.call('GET', '/api/people', owner.auth);
  assert.equal(people.json.people.length, 3);
  assert.deepEqual(Object.keys(people.json.people[0]).sort(), ['created_at', 'id', 'joined_at', 'label', 'last_day', 'me', 'state']);
  assert.deepEqual((await s.call('GET', '/api/songs', owner.auth)).json.songs, []);
  assert.equal((await s.call('GET', '/api/people', a.auth)).status, 403);
  assert.equal((await s.call('POST', '/api/people', a.auth, { label: 'x' })).status, 403);
});
test('a wrong key opens nothing, and a blob does not open in another place', async () => {
  const { blob } = (await s.call('GET', '/api/songs', a.auth)).json.songs[0];
  await assert.rejects(open(b.vault, context.song(songA), blob), CannotOpen);
  await assert.rejects(open(a.auth, context.song(songA), blob), CannotOpen);
  await assert.rejects(open(a.vault, context.song(newId()), blob), CannotOpen);
  await assert.rejects(open(a.vault, context.song(songA), blob.slice(0, -8) + 'AAAAAAAA'), CannotOpen);
});
test('no key, a made-up key, or a token from the other door is refused', async () => {
  const { tokens } = await s.connect(b);
  for (const key of [undefined, randomToken(), 'x', a.vault, a.secret, tokens.access_token, tokens.refresh_token]) assert.equal((await s.call('GET', '/api/songs', key)).status, 401);
  for (const key of [undefined, randomToken(), a.auth, a.vault, tokens.refresh_token]) assert.equal((await s.call('POST', '/mcp', key, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status, 401);
});
test("another person's assistant cannot reach the song", async () => {
  const mine = await s.connect(a), theirs = await s.connect(b);
  assert.match((await s.tool(mine.tokens.access_token, 'get_song', { id: songA })).text, new RegExp(TITLE));
  for (const [name, args] of [['list_songs', {}], ['get_song', { id: songA }], ['update_song', { id: songA, text: 'Название: x\nC4' }], ['delete_song', { id: songA }], ['share_song', { id: songA }], ['get_song', { id: { a: 1 } }], ['get_song', { id: "' OR 1=1 --" }], ['get_song', { id: songA, user_id: 2 }]] as const) {
    const r = await s.tool(theirs.tokens.access_token, name, args);
    assert.ok(!JSON.stringify(r.raw).includes(TITLE), name);
    if (name !== 'list_songs') assert.ok(r.isError, name);
  }
  assert.equal((await s.call('GET', '/api/songs', a.auth)).json.songs.length, 1);
});
test('even if the server mixed up two people, the key would not fit', async () => {
  // Simulates a bug in our own SQL: A's record is planted among B's songs.
  s.db.run('INSERT INTO songs SELECT (SELECT id FROM users WHERE label = ?), id, blob, version, last_op, updated_at FROM songs WHERE id = ?', 'Участник 2', songA);
  const { tokens } = await s.connect(b);
  for (const [name, args] of [['list_songs', {}], ['get_song', { id: songA }], ['share_song', { id: songA }]] as const) {
    const r = await s.tool(tokens.access_token, name, args);
    assert.ok(r.isError && /cannot be opened/.test(r.text) && !JSON.stringify(r.raw).includes(TITLE), name);
  }
  s.db.run('DELETE FROM songs WHERE user_id = (SELECT id FROM users WHERE label = ?)', 'Участник 2');
});
test('a revoked link stops working, and a link without its key is useless', async () => {
  const id = newId(), key = randomToken();
  await s.call('POST', '/api/shares', a.auth, { id, blob: await seal(key, context.share(id), demoSong(TITLE)), note: await seal(a.vault, context.shareNote(id), { title: TITLE, key }) });
  assert.equal((await s.call('GET', `/api/shares/${id}`)).status, 401);
  const got = await s.call('GET', `/api/shares/${id}`, b.auth);
  assert.deepEqual(Object.keys(got.json), ['blob']);
  assert.equal((await open<any>(key, context.share(id), got.json.blob)).text, demoSong(TITLE).text);
  await assert.rejects(open(randomToken(), context.share(id), got.json.blob), CannotOpen);
  assert.deepEqual((await s.call('GET', '/api/shares', b.auth)).json.shares, []);
  await s.call('DELETE', `/api/shares/${id}`, b.auth);
  assert.equal((await s.call('GET', `/api/shares/${id}`, b.auth)).status, 200, 'a stranger cannot revoke it');
  await s.call('DELETE', `/api/shares/${id}`, a.auth);
  assert.equal((await s.call('GET', `/api/shares/${id}`, b.auth)).status, 404);
});
test('group songs are visible to members only, and removal closes the door', async () => {
  const id = newId(), key = randomToken(), join1 = randomToken(), member = newId(), sid = newId();
  const make = async (who: Account, name: string, j: string) => ({ group_key: await seal(who.vault, context.groupKey(id), { key, join: j }), name: await seal(key, context.member(id, name), name) });
  assert.equal((await s.call('POST', '/api/groups', a.auth, { id, join: join1, member, info: await seal(key, context.groupInfo(id), { name: 'Альты' }), ...await make(a, 'a', join1) })).status, 204);
  assert.equal((await s.call('PUT', `/api/groups/${id}/songs/${sid}`, a.auth, { blob: await seal(key, context.groupSong(id, sid), { source: songA, ...demoSong(TITLE) }) })).status, 204);
  assert.deepEqual((await s.call('GET', '/api/groups', b.auth)).json.groups, []);
  const blob = await seal(key, context.groupSong(id, sid), {});
  assert.equal((await s.call('PUT', `/api/groups/${id}/songs/${newId()}`, b.auth, { blob })).status, 404);
  assert.equal((await s.call('POST', `/api/groups/${id}/join`, b.auth, { join: randomToken(), member: newId(), ...await make(b, 'b', join1) })).status, 404);
  assert.equal((await s.call('POST', `/api/groups/${id}/join`, b.auth, { join: join1, member: newId(), ...await make(b, 'b', join1) })).status, 204);
  const g = (await s.call('GET', '/api/groups', b.auth)).json.groups[0];
  assert.equal(g.songs.length, 1);
  assert.equal((await s.call('PUT', `/api/groups/${id}/songs/${sid}`, b.auth, { blob })).status, 403, 'members cannot replace the songs of others');
  assert.equal((await s.call('DELETE', `/api/groups/${id}/songs/${sid}`, b.auth)).status, 404);
  assert.equal((await s.call('POST', `/api/groups/${id}/link`, b.auth, { join: randomToken(), ...await make(b, 'b', join1) })).status, 403);
  const memberB = g.members.find((m: any) => m.me).id, join2 = randomToken();
  assert.equal((await s.call('POST', `/api/groups/${id}/link`, a.auth, { join: join2, remove: memberB, ...await make(a, 'a', join2) })).status, 204);
  assert.deepEqual((await s.call('GET', '/api/groups', b.auth)).json.groups, []);
  assert.equal((await s.call('POST', `/api/groups/${id}/join`, b.auth, { join: join1, member: newId(), ...await make(b, 'b', join1) })).status, 404, 'the old link is dead');
});
test('an unencrypted song is not accepted by mistake', async () => {
  for (const blob of ['', 'x', JSON.stringify(demoSong(TITLE)), Buffer.from(JSON.stringify(demoSong(TITLE)).repeat(9)).toString('base64url')]) {
    assert.equal((await s.call('PUT', `/api/songs/${newId()}`, a.auth, { base: 0, op: newId(), blob })).status, 400);
  }
});
test('foreign sites cannot call the server from a browser', async () => {
  assert.equal((await s.call('GET', '/api/songs', a.auth, undefined, { origin: 'https://evil.example' })).status, 403);
  const { tokens } = await s.connect(a);
  assert.equal((await s.call('POST', '/mcp', tokens.access_token, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await s.call('GET', '/api/me')).headers.get('access-control-allow-origin'), null);
});

test('database, journal files, backup and logs hold no title, lyric or key', async () => {
  const { tokens } = await s.connect(a);
  const made = await s.tool(tokens.access_token, 'add_song', demoSong('Через-помощника', 'ти-хо'));
  const agentKey = randomToken();
  assert.equal((await s.call('POST', '/api/assistants', a.auth, { key_hash: await sha256(agentKey), wrapped: await seal(await derive(agentKey, 'wrap'), context.grant, { vault: a.vault }) })).status, 204);
  assert.equal((await s.tool(agentKey, 'list_songs')).isError, false, 'an agent with a plain key works');
  const link = (await s.tool(tokens.access_token, 'share_song', { id: made.data.id })).data.link as string;
  await s.tool(tokens.access_token, 'add_song', { text: 'Название: Плохая-песня-с-ошибкой\nой' });
  await s.call('POST', '/mcp', tokens.access_token, '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"title":"Оборванный-запрос"');
  await s.call('PUT', `/api/songs/${newId()}`, a.auth, '{"blob": Оборванный-запрос');

  const copy = join(dir, 'backup.db');
  s.db.run('VACUUM INTO ?', copy);
  const files = readdirSync(dir).map(f => readFileSync(join(dir, f)));
  const words = [TITLE, 'Через-помощника', 'Плохая-песня', 'Оборванный', 'Альты', 'пока', 'по-', 'ти-', 'Название', 'Куплет', link.split('.').at(-1)!, agentKey, tokens.access_token, tokens.refresh_token, ...secretsOf(a), ...secretsOf(b), ...secretsOf(owner)];
  for (const word of words) {
    for (const bytes of files) assert.ok(!bytes.includes(Buffer.from(word)), `"${word}" is in a database file`);
    assert.ok(!s.logs.join('\n').includes(word), `"${word}" is in the log`);
  }
  assert.ok(s.logs.some(l => l.includes('bad_json')), 'the broken requests were logged, without content');
  assert.ok(!s.logs.join('\n').includes(made.data.id), 'ids stay out of the log as well');

  // A thief with the backup: nothing stored in it works as a key for anything in it.
  const db = new DatabaseSync(copy, { readOnly: true }), candidates = new Set<string>();
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]) {
    for (const row of db.prepare(`SELECT * FROM ${name}`).all()) for (const v of Object.values(row)) if (typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)) candidates.add(v);
  }
  assert.ok(candidates.size >= 5);
  const songs = db.prepare('SELECT id, blob FROM songs').all() as { id: string; blob: string }[];
  const wrapped = db.prepare('SELECT wrapped FROM tokens').all() as { wrapped: string }[];
  for (const c of candidates) {
    const acc = await accountFrom(c), wrap = await derive(c, 'wrap');
    for (const k of [c, acc.vault, acc.auth, wrap]) {
      for (const x of songs) await assert.rejects(open(k, context.song(x.id), x.blob), CannotOpen);
      for (const x of wrapped) await assert.rejects(open(k, context.grant, x.wrapped), CannotOpen);
    }
  }
  db.close();
});
