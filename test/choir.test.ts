// One link for the whole choir, and nothing for those who have not entered.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { demoSong, startServer, type TestServer } from './helpers.ts';
import { accountFrom, context, newId, open, randomToken, seal, sha256, type Account } from '../src/shared/crypto.ts';
import { CHOIR_LIMIT } from '../src/server/app.ts';
import { ELOCHKA } from '../src/shared/elochka.ts';

let s: TestServer, owner: Account;
before(async () => { s = await startServer(); owner = await s.join('Владелец', true); });
after(() => s.stop());

const newLink = async (t = s, who = owner) => {
  const token = randomToken();
  assert.equal((await t.call('PUT', '/api/choir', who.auth, { token_hash: await sha256(token), sealed: await seal(who.vault, context.choir, token) })).status, 204);
  return token;
};
const enter = (choir: string, auth: string, label = 'Певица', t = s) => t.call('POST', '/api/choir/join', undefined, { choir, auth, label });
const people = async () => (await s.call('GET', '/api/people', owner.auth)).json as { people: any[]; choir: any };

test('without a library the server gives neither the common song nor any list', async () => {
  for (const path of ['/api/common', '/api/songs', '/api/groups', '/api/shares', '/api/people', '/api/me', '/api/assistants']) {
    for (const key of [undefined, randomToken()]) {
      const r = await s.call('GET', path, key);
      assert.equal(r.status, 401, path); assert.deepEqual(Object.keys(r.json), ['error']);
    }
  }
  assert.equal((await s.call('PUT', '/api/choir', undefined, {})).status, 401);
  assert.equal((await s.call('GET', '/api/common', (await s.join('Участник')).auth)).json.songs[0].full, ELOCHKA);
  // A page opened before the songs had a tempo refuses a line it does not know; the rest is the same.
  assert.equal((await s.call('GET', '/api/common', (await s.join('Участник')).auth)).json.songs[0].text, ELOCHKA.replace('Темп: 151\n', ''));
});
test('nothing is for search engines', async () => {
  for (const path of ['/', '/health', '/api/me']) assert.match((await s.call('GET', path)).headers.get('x-robots-tag')!, /noindex/);
});
test('two people enter by one link, see the common song and not each other', async () => {
  const link = await newLink(), a = await accountFrom(randomToken()), b = await accountFrom(randomToken());
  assert.deepEqual((await enter(link, a.auth, ' Анна ')).json, { label: 'Анна', owner: false });
  assert.equal((await enter(link, b.auth, 'Белла')).status, 200);
  await s.addSong(a, demoSong('Только моя'));
  assert.equal((await s.call('GET', '/api/songs', a.auth)).json.songs.length, 1);
  assert.deepEqual((await s.call('GET', '/api/songs', b.auth)).json.songs, []);
  assert.deepEqual((await s.call('GET', '/api/songs', owner.auth)).json.songs, []);
  assert.equal((await s.call('GET', '/api/people', a.auth)).status, 403);
  assert.equal((await s.call('PUT', '/api/choir', a.auth, {})).status, 403);
  assert.equal((await s.call('DELETE', '/api/choir', a.auth)).status, 403);
  const seen = await people(), anna = seen.people.find(p => p.label === 'Анна');
  assert.equal(anna.state, 'active'); assert.ok(anna.joined_at); assert.match(anna.last_day, /^\d{4}-\d\d-\d\d$/);
  assert.equal(seen.choir.used, 2);
  assert.equal(await open(owner.vault, context.choir, seen.choir.sealed), link, 'the owner can copy the link again');
  assert.ok(!JSON.stringify(s.db.all('SELECT * FROM choir')).includes(link), 'the link itself is not in the database');

  await s.call('POST', `/api/people/${anna.id}/withdraw`, owner.auth, {});
  assert.equal((await s.call('GET', '/api/common', a.auth)).json.error, 'access_withdrawn');
  assert.equal((await enter(link, a.auth)).json.error, 'access_withdrawn');
  assert.equal((await s.call('GET', '/api/common', b.auth)).status, 200, 'the others stay');
});
test('a double tap and a repeat after a lost answer give one library', async () => {
  const link = await newLink(), me = await accountFrom(randomToken()), before = (await people()).people.length;
  const r = await Promise.all(Array.from({ length: 6 }, () => enter(link, me.auth)));
  assert.deepEqual(r.map(x => x.status), Array(6).fill(200));
  const now = await people();
  assert.equal(now.people.length, before + 1); assert.equal(now.choir.used, 1);
});
test('a replaced or switched off link lets nobody in, those inside stay', async () => {
  const first = await newLink(), inside = await accountFrom(randomToken());
  assert.equal((await enter(first, inside.auth)).status, 200);
  const second = await newLink();
  assert.equal((await enter(first, randomToken())).json.error, 'choir_closed');
  assert.equal((await enter(second, randomToken())).status, 200);
  assert.equal((await s.call('DELETE', '/api/choir', owner.auth)).status, 204);
  assert.equal((await enter(second, randomToken())).json.error, 'choir_closed');
  assert.equal((await enter(randomToken(), randomToken())).status, 404);
  assert.equal((await people()).choir, null);
  assert.equal((await s.call('GET', '/api/songs', inside.auth)).status, 200);
  assert.equal((await s.call('POST', '/api/claim', undefined, { invite: second, auth: randomToken() })).status, 404, 'it is not a personal invitation');
});
test('a link is needed with a name, and opening the page spends nothing', async () => {
  const link = await newLink();
  for (const label of ['', '   ', 'x'.repeat(61), 5]) assert.equal((await enter(link, randomToken(), label as string)).json.error, 'bad_label');
  await s.call('GET', '/'); await s.call('HEAD', '/');
  assert.equal((await people()).choir.used, 0);
});
test('a full link and a crowd from one address are stopped', async () => {
  const t = await startServer(), boss = await t.join('Владелец', true), link = await newLink(t, boss);
  t.db.run('UPDATE choir SET used = ?', CHOIR_LIMIT - 1);
  assert.equal((await enter(link, randomToken(), 'А', t)).status, 200);
  assert.equal((await enter(link, randomToken(), 'Б', t)).json.error, 'choir_full');
  const next = await newLink(t, boss);
  let status = 200, tries = 0;
  while (status === 200 && tries < 150) { status = (await enter(next, randomToken(), 'В', t)).status; tries++; }
  assert.equal(status, 429); assert.ok(tries > 40 && tries < 100, String(tries));
  await t.stop();
});
test('changing the key of the owner keeps the choir link readable', async () => {
  const t = await startServer(), boss = await t.join('Владелец', true), link = await newLink(t, boss), next = await accountFrom(randomToken());
  const { created_at } = (await t.call('GET', '/api/people', boss.auth)).json.choir;
  const choir = { created_at, sealed: await seal(next.vault, context.choir, link) };
  assert.equal((await t.call('POST', '/api/rotate', boss.auth, { auth: next.auth, songs: [], shares: [], groups: [], choir })).status, 204);
  assert.equal(await open(next.vault, context.choir, (await t.call('GET', '/api/people', next.auth)).json.choir.sealed), link);
  assert.equal((await enter(link, randomToken(), 'Г', t)).status, 200);
  await t.stop();
});

test('the database of the previous version opens with everything in it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'htn-old-')), path = join(dir, 'old.db'), boss = await accountFrom(randomToken()), waiting = randomToken();
  const old = new DatabaseSync(path), put = (sql: string, ...v: (string | number | null)[]) => old.prepare(sql).run(...v);
  old.exec(readFileSync(new URL('./schema-1.sql', import.meta.url), 'utf8'));
  put('INSERT INTO users VALUES (1, ?, ?, 1, 1000, ?, NULL)', await sha256(boss.auth), 'Владелец', '2026-12-24');
  put('INSERT INTO invites VALUES (?, ?, ?, 1, 1, 2, NULL, 1)', newId(), await sha256(randomToken()), 'Владелец');
  put('INSERT INTO invites VALUES (?, ?, ?, 0, 1, ?, NULL, NULL)', newId(), await sha256(waiting), 'Приглашён', Date.now() + 1e9);
  const ids = [newId(), newId()];
  for (const id of ids) put('INSERT INTO songs VALUES (1, ?, ?, 3, ?, 5)', id, await seal(boss.vault, context.song(id), demoSong('Песня ' + id)), newId());
  const tables = ['users', 'invites', 'songs', 'shares', 'groups', 'members', 'group_songs', 'grants', 'tokens'], dump = (db: DatabaseSync) => JSON.stringify(tables.map(t => db.prepare(`SELECT * FROM ${t}`).all()));
  const saved = dump(old); old.close();
  const t = await startServer(path);
  assert.equal(dump(t.db.raw), saved, 'not a row changed');
  const songs = (await t.call('GET', '/api/songs', boss.auth)).json.songs;
  assert.deepEqual(songs.map((x: any) => x.id).sort(), [...ids].sort());
  for (const x of songs) assert.equal((await open<any>(boss.vault, context.song(x.id), x.blob)).text, demoSong('Песня ' + x.id).text);
  assert.equal((await t.call('POST', '/api/claim', undefined, { invite: waiting, auth: randomToken() })).status, 200, 'an invitation sent before still works');
  assert.equal((await enter(await newLink(t, boss), randomToken(), 'Новенькая', t)).status, 200);
  await t.stop(); rmSync(dir, { recursive: true });
});
