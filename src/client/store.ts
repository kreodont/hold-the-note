import { account, acceptNewKey, api, ApiError, dropNewKey, Offline, prepareNewKey, who } from './account.ts';
import { CannotOpen, accountFrom, context, derive, newId, open, randomToken, seal, sha256, type GroupKey, type GroupSong, type ShareNote, type StoredSong } from '../shared/crypto.ts';
import { formatSong, parseSong, type Song } from '../shared/song.ts';

/** Whatever comes out of a blob, also one made by another person, is checked before it is shown. */
function checked(text: unknown): Song {
  const { song } = parseSong(text);
  if (!song) throw new CannotOpen();
  return song;
}

// The device keeps its own (sealed) copy of the library. An edit is first written here and only
// then sent, so a broken connection never loses it.
export type MySong = { id: string; version: number; song: Song; waiting: boolean };
export type Share = { id: string; title: string; key: string; created_at: number };
export type Group = { id: string; name: string; owner: boolean; key: string; join: string; members: { id: string; name: string; me: boolean }[]; songs: { id: string; source: string; song: Song; mine: boolean }[] };
type Row = { id: string; version: number; updated_at: number; blob: string };
type Pending = { base: number; op: string; blob: string; tried: string[] } | { remove: true };
type RawGroup = { id: string; info: string; group_key: string; owner: boolean; members: { id: string; name: string; me: number }[]; songs: { id: string; blob: string; mine: number }[] };

const read = <T>(key: string, empty: T): T => { try { return JSON.parse(localStorage.getItem(key) ?? '') as T; } catch { return empty; } };
const outbox = () => read<Record<string, Pending>>('htn-outbox', {});
function setOutbox(change: (o: Record<string, Pending>) => void) {
  const o = outbox(); change(o);
  try { localStorage.setItem('htn-outbox', JSON.stringify(o)); }
  catch { localStorage.removeItem('htn-songs'); localStorage.setItem('htn-outbox', JSON.stringify(o)); }
}
const cache = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { localStorage.removeItem(key); } };

export let songs: MySong[] = [];
export let groups: Group[] = [];
export let unreadable = 0;
export let trouble = '';
let listener = () => {};
export const onChange = (f: () => void) => { listener = f; };
export const waitingCount = () => Object.keys(outbox()).length;

async function rebuild(rows = read<Row[]>('htn-songs', [])) {
  const a = account;
  if (!a) { songs = []; groups = []; unreadable = 0; listener(); return; }
  const pending = outbox(), out: MySong[] = [];
  let bad = 0;
  const add = async (id: string, version: number, blob: string, waiting: boolean) => {
    try { out.push({ id, version, waiting, song: checked((await open<StoredSong>(a.vault, context.song(id), blob)).text) }); } catch { bad++; }
  };
  for (const r of rows) {
    const p = pending[r.id];
    if (p && 'remove' in p) continue;
    if (p) await add(r.id, r.version, p.blob, true); else await add(r.id, r.version, r.blob, false);
  }
  for (const [id, p] of Object.entries(pending)) if (!('remove' in p) && !rows.some(r => r.id === id)) await add(id, 0, p.blob, true);
  const list: Group[] = [];
  for (const g of read<RawGroup[]>('htn-groups', [])) {
    try {
      const { key, join } = await open<GroupKey>(a.vault, context.groupKey(g.id), g.group_key);
      const group: Group = { id: g.id, key, join, owner: g.owner, name: (await open<{ name: string }>(key, context.groupInfo(g.id), g.info)).name, members: [], songs: [] };
      for (const m of g.members) group.members.push({ id: m.id, me: !!m.me, name: await open<string>(key, context.member(g.id, m.id), m.name).catch(() => 'без имени') });
      for (const s of g.songs) try { const { source, text } = await open<GroupSong>(key, context.groupSong(g.id, s.id), s.blob); group.songs.push({ id: s.id, mine: !!s.mine, source, song: checked(text) }); } catch { bad++; }
      list.push(group);
    } catch { bad++; }
  }
  if (a !== account) return;
  songs = out.sort((x, y) => x.song.title.localeCompare(y.song.title, 'ru')); groups = list; unreadable = bad;
  listener();
}

/** Songs for the whole choir. They come only to those who have entered, and stay on the device for the next opening. */
export type Common = { id: string; song: Song };
export let common: Common[] = [];
type CommonText = { id: string; text: string; /** the same with everything `text` lacks */ full?: string };
const readCommon = (list: CommonText[]) => list.flatMap(({ id, text, full }) => { const { song } = parseSong(full ?? text); return song ? [{ id, song }] : []; });
export async function loadCommon() {
  const { songs: list } = await api<{ songs: CommonText[] }>('GET', '/api/common');
  common = readCommon(list);
  cache('htn-common', list);
}

let sending: Promise<void> | null = null;
const send = () => sending ??= sendAll().finally(() => { sending = null; });
async function sendAll() {
  trouble = '';
  for (const [id, p] of Object.entries(outbox())) {
    try {
      if ('remove' in p) { await api('DELETE', `/api/songs/${id}`); setOutbox(o => { if (o[id] && 'remove' in o[id]) delete o[id]; }); continue; }
      // Noted before sending: if the answer is lost, the server can still recognise this attempt.
      setOutbox(o => { const q = o[id]; if (q && !('remove' in q) && q.op === p.op && !q.tried.includes(p.op)) q.tried = [...q.tried, p.op].slice(-20); });
      const { version } = await api<{ version: number }>('PUT', `/api/songs/${id}`, p);
      setOutbox(o => {
        const q = o[id];
        if (q && !('remove' in q)) { if (q.op === p.op) delete o[id]; else { q.base = version; q.tried = []; } }
      });
      const rows = read<Row[]>('htn-songs', []).filter(r => r.id !== id);
      cache('htn-songs', [...rows, { id, version, updated_at: Date.now(), blob: p.blob }]);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'changed_elsewhere' && !('remove' in p)) {
        // Edited on two devices: keep both, never overwrite silently.
        const song = checked((await open<StoredSong>(account!.vault, context.song(id), p.blob)).text), copy = newId();
        const blob = await seal(account!.vault, context.song(copy), { text: formatSong({ ...song, title: `${song.title.slice(0, 100)} (моя правка)` }) });
        setOutbox(o => { delete o[id]; o[copy] = { base: 0, op: newId(), blob, tried: [] }; });
        trouble = `«${song.title}» поменяли и на другом устройстве. Твоя правка сохранена отдельной песней.`;
        continue;
      }
      if (e instanceof Offline) { trouble = 'Нет связи. Песни сохранены на этом устройстве и уйдут сами, когда связь появится.'; return; }
      trouble = (e as Error).message;
      return;
    }
  }
}
export async function sync() {
  if (!account) return rebuild();
  await send();
  if (waitingCount() && !trouble) await send();
  const a = account;
  try {
    const [s, g] = await Promise.all([api<{ songs: Row[] }>('GET', '/api/songs'), api<{ groups: RawGroup[] }>('GET', '/api/groups'), loadCommon()]);
    if (a !== account) return;
    cache('htn-songs', s.songs); cache('htn-groups', g.groups);
    await rebuild(s.songs);
  } catch (e) {
    trouble ||= (e as Error).message;
    await rebuild();
  }
}
export const loadLocal = () => { common = readCommon(read('htn-common', [])); return rebuild(); };

export async function saveSong(id: string | null, song: Song): Promise<string> {
  const target = id ?? newId(), blob = await seal(account!.vault, context.song(target), { text: formatSong(song) });
  const rows = read<Row[]>('htn-songs', []);
  setOutbox(o => {
    const before = o[target];
    o[target] = before && !('remove' in before) ? { ...before, op: newId(), blob } : { base: rows.find(r => r.id === target)?.version ?? 0, op: newId(), blob, tried: [] };
  });
  await rebuild();
  void sync();
  return target;
}
export async function removeSong(id: string) {
  setOutbox(o => { o[id] = { remove: true }; });
  await rebuild();
  void sync();
}
export const alreadyHave = (song: Song) => songs.find(s => formatSong(s.song) === formatSong(song));

export async function shareByLink(song: Song): Promise<string> {
  const id = newId(), key = randomToken(), note: ShareNote = { title: song.title, key };
  await api('POST', '/api/shares', { id, blob: await seal(key, context.share(id), { text: formatSong(song) }), note: await seal(account!.vault, context.shareNote(id), note) });
  return shareLink({ id, key });
}
export const shareLink = (s: { id: string; key: string }) => `${location.origin}/#s=${s.id}.${s.key}`;
export async function myShares(): Promise<Share[]> {
  const { shares } = await api<{ shares: { id: string; note: string; created_at: number }[] }>('GET', '/api/shares');
  return Promise.all(shares.map(async s => ({ id: s.id, created_at: s.created_at, ...await open<ShareNote>(account!.vault, context.shareNote(s.id), s.note) })));
}
export const revokeShare = (id: string) => api('DELETE', `/api/shares/${id}`);
export async function openShared(id: string, key: string): Promise<Song> {
  const { blob } = await api<{ blob: string }>('GET', `/api/shares/${id}`);
  try { return checked((await open<StoredSong>(key, context.share(id), blob)).text); } catch (e) { throw e instanceof CannotOpen ? new Error('Ссылка неполная: скопируй её целиком ещё раз.') : e; }
}

export const groupLink = (g: { id: string; join: string; key: string }) => `${location.origin}/#g=${g.id}.${g.join}.${g.key}`;
export async function createGroup(name: string, myName: string) {
  const id = newId(), key = randomToken(), join = randomToken(), member = newId();
  await api('POST', '/api/groups', { id, join, member, info: await seal(key, context.groupInfo(id), { name }), group_key: await seal(account!.vault, context.groupKey(id), { key, join }), name: await seal(key, context.member(id, member), myName) });
  await sync();
}
export async function lookAtGroup(id: string, join: string, key: string): Promise<{ name: string; member: boolean }> {
  const r = await api<{ info: string; member: boolean }>('POST', `/api/groups/${id}/look`, { join });
  try { return { ...await open<{ name: string }>(key, context.groupInfo(id), r.info), member: r.member }; } catch { throw new Error('Ссылка неполная: скопируй её целиком ещё раз.'); }
}
export async function joinGroup(id: string, join: string, key: string, myName: string) {
  const member = newId();
  await api('POST', `/api/groups/${id}/join`, { join, member, group_key: await seal(account!.vault, context.groupKey(id), { key, join }), name: await seal(key, context.member(id, member), myName) });
  await sync();
}
/** A new link for the group; the old one stops working. Can drop a member in the same step. */
export async function renewGroupLink(g: Group, remove?: string) {
  const join = randomToken();
  await api('POST', `/api/groups/${g.id}/link`, { join, group_key: await seal(account!.vault, context.groupKey(g.id), { key: g.key, join }), ...(remove ? { remove } : {}) });
  await sync();
}
export async function leaveGroup(g: Group) { await api('DELETE', `/api/groups/${g.id}`); await sync(); }
export async function shareWithGroup(g: Group, source: string, song: Song) {
  const id = g.songs.find(s => s.mine && s.source === source)?.id ?? newId(), value: GroupSong = { source, text: formatSong(song) };
  await api('PUT', `/api/groups/${g.id}/songs/${id}`, { blob: await seal(g.key, context.groupSong(g.id, id), value) });
  await sync();
}
export async function removeFromGroup(g: Group, id: string) { await api('DELETE', `/api/groups/${g.id}/songs/${id}`); await sync(); }

/** The link for the whole choir. The server knows only its hash; the owner's own key opens the copy to show again. */
export type Choir = { sealed: string; created_at: number; used: number; limit: number };
export const choirLink = (token: string) => `${location.origin}/#c=${token}`;
export const openChoir = (c: Choir) => open<string>(account!.vault, context.choir, c.sealed).catch(() => null);
export async function newChoirLink() {
  const token = randomToken();
  await api('PUT', '/api/choir', { token_hash: await sha256(token), sealed: await seal(account!.vault, context.choir, token) });
}

/** Re-seals everything with a fresh key. The old personal link and all assistants stop working. */
export async function changeKey() {
  await sync();
  if (waitingCount()) throw new Error('Сначала дождись, пока все песни отправятся на сервер.');
  const old = account!;
  const [s, sh, g] = await Promise.all([api<{ songs: Row[] }>('GET', '/api/songs'), api<{ shares: { id: string; note: string }[] }>('GET', '/api/shares'), api<{ groups: RawGroup[] }>('GET', '/api/groups')]);
  const { choir } = who().owner ? await api<{ choir: Choir | null }>('GET', '/api/people') : { choir: null };
  const token = choir && await openChoir(choir), next = await accountFrom(prepareNewKey());
  const again = async (ctx: string, blob: string) => seal(next.vault, ctx, await open(old.vault, ctx, blob));
  try {
    const body = {
      auth: next.auth,
      songs: await Promise.all(s.songs.map(async r => ({ id: r.id, version: r.version, blob: await again(context.song(r.id), r.blob) }))),
      shares: await Promise.all(sh.shares.map(async r => ({ id: r.id, note: await again(context.shareNote(r.id), r.note) }))),
      groups: await Promise.all(g.groups.map(async r => ({ id: r.id, group_key: await again(context.groupKey(r.id), r.group_key) }))),
      ...(token ? { choir: { sealed: await seal(next.vault, context.choir, token), created_at: choir!.created_at } } : {}),
    };
    await api('POST', '/api/rotate', body);
  } catch (e) {
    if (e instanceof Offline) {
      // Unknown whether it went through; ask with the new key, and keep it aside if there is no answer.
      try { await api('GET', '/api/me', undefined, next.auth); } catch (e2) {
        if (e2 instanceof ApiError) dropNewKey();
        throw e2 instanceof ApiError ? e : new Error('Связь оборвалась на смене ключа. Открой страницу ещё раз при хорошей связи: она сама разберётся, какой ключ действует.');
      }
    } else { dropNewKey(); throw e; }
  }
  acceptNewKey(next);
  await sync();
}

/** A key for an agent that cannot open a sign-in page. Shown once; only its hash leaves the device. */
export async function newAgentKey(): Promise<string> {
  const key = randomToken();
  await api('POST', '/api/assistants', { key_hash: await sha256(key), wrapped: await seal(await derive(key, 'wrap'), context.grant, { vault: account!.vault }) });
  return key;
}
