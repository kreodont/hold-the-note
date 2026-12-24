import { account, restore, signIn } from './account.ts';
import * as store from './store.ts';
import { elochka } from '../shared/elochka.ts';
import { consent } from './consent.ts';
import * as views from './views.ts';
import { singSong, setSongs, startTrainer, stopRecording, type Choice } from './trainer.ts';
import { $, button, h, say } from './ui.ts';

const trainer = $('trainer'), view = $('view');
const choices = (): Choice[] => [
  { id: 'elochka', shelf: 'Общие', song: elochka },
  ...store.songs.map(s => ({ id: s.id, shelf: 'Мои', song: s.song })),
  ...store.groups.flatMap(g => g.songs.filter(s => !s.mine).map(s => ({ id: `${g.id}/${s.id}`, shelf: `Группа «${g.name}»`, song: s.song }))),
];

let where = 'sing', serial = 0;
/** What brought the person here (a shared song, an assistant) and must go on after signing in. */
let after: string | null = null;

function show(el: HTMLElement | null) {
  trainer.hidden = !!el; view.hidden = !el;
  view.replaceChildren(...(el ? [el] : []));
  scrollTo(0, 0);
}
/** Secrets live in the address only for the moment of opening it. */
const cleanAddress = () => { if (location.hash) history.replaceState(history.state, '', location.pathname.startsWith('/oauth/') ? location.pathname + location.search : '/'); };

function go(to: string) {
  if (to !== where) history.pushState({ to }, '');
  void render(to);
}
async function render(to: string) {
  const turn = ++serial;
  stopRecording();
  cleanAddress();
  const [name, arg = ''] = to.split(/:(.*)/s);
  if (name === 'leave') { history.replaceState(null, '', '/'); location.reload(); return; }
  if (name === 'sing') {
    where = 'sing'; show(null);
    if (arg && !singSong(arg)) say('Этой песни здесь больше нет', true);
    return;
  }
  where = to;
  const put = (el: HTMLElement) => { if (turn === serial) show(el); };
  const wait = async (work: Promise<HTMLElement>) => {
    put(h('div', {}, h('div', { class: 'panel' }, 'Открываю…')));
    try { put(await work); } catch (e) { put(h('div', {}, h('div', { class: 'top' }, h('h1', {}, 'Не получилось')), h('div', { class: 'panel' }, h('p', { class: 'notice' }, (e as Error).message), h('div', { class: 'row' }, button('Попробовать ещё раз', () => render(to)), button('Мои песни', () => go('library')))))); }
  };
  if (name === 'invite') return put(views.inviteScreen(arg, go, () => { void store.sync(); go(after ?? 'welcome'); after = null; }));
  if (!account) {
    if (['consent', 'share', 'join'].includes(name!)) after = to;
    return put(views.welcome(go, useHash, name === 'consent' ? 'agent' : name === 'share' || name === 'join' ? 'share' : ''));
  }
  if (name === 'library') { put(views.library(go)); void store.sync(); return; }
  if (name === 'welcome') return put(views.keyScreen(go, true));
  if (name === 'key') return put(views.keyScreen(go, false));
  if (name === 'group') return put(views.newGroup(go));
  if (name === 'agent') return wait(views.agent(go));
  if (name === 'people') return wait(views.people(go));
  if (name === 'share') { const [id = '', key = ''] = arg.split('.'); return wait(views.sharedSong(id, key, go)); }
  if (name === 'join') { const [id = '', join = '', key = ''] = arg.split('.'); return wait(views.groupInvite(id, join, key, go)); }
  if (name === 'consent') return wait(consent());
  if (name === 'new') return put(views.songField(undefined, go));
  if (name === 'edit') { const mine = store.songs.find(s => s.id === arg); if (mine) return put(views.songField(mine, go)); }
  go('library');
}
/** Repaints only when something really changed, so an open "Share" panel is not closed by a timer. */
let painted = '';
function redrawLibrary() {
  const now = JSON.stringify([store.songs, store.groups, store.trouble, store.unreadable]);
  if (now === painted) return;
  painted = now;
  if (where === 'library') { const y = scrollY; show(views.library(go)); scrollTo(0, y); }
}

/** Links: i invitation, k personal key, s shared song, g group, song own song, or a shared song's name. */
function useHash(hash: string): boolean {
  const [, kind, value] = /^([ikgs]|song)=([A-Za-z0-9_.-]+)$/.exec(hash) ?? [];
  const old = !kind && hash === 'elochka';
  if (!kind && !old) return false;
  cleanAddress();
  if (old) { void render('sing:elochka'); return true; }
  const to = kind === 'song' ? 'sing:' + value : kind === 's' ? 'share:' + value : kind === 'g' ? 'join:' + value : '';
  if (to) go(to);
  else if (kind === 'i') { if (account) { say('Ты уже вошёл на этом устройстве'); void render('library'); } else go('invite:' + value); }
  else if (kind === 'k') void enterWithKey(value!);
  return true;
}
async function enterWithKey(secret: string, sure = false) {
  if (account?.secret === secret) { void render(after ?? 'sing'); after = null; return; }
  if (account && !sure) {
    show(h('div', {}, h('div', { class: 'top' }, h('h1', {}, 'Другой ключ')), h('div', { class: 'panel' }, h('p', {}, 'На этом устройстве уже открыты другие песни. Войти по новой ссылке вместо них?'),
      store.waitingCount() > 0 && h('p', { class: 'notice' }, 'Здесь есть песни, которые ещё не отправлены. Они пропадут.'),
      h('div', { class: 'row' }, button('Войти по новой', () => enterWithKey(secret, true)), button('Остаться', () => render('library'), 'primary')))));
    return;
  }
  show(h('div', {}, h('div', { class: 'panel' }, 'Открываю…')));
  try {
    await signIn(secret);
    void store.sync();
    say('Ты вошёл');
    go(after ?? 'library'); after = null;
  } catch (e) {
    show(h('div', {}, h('div', { class: 'top' }, h('h1', {}, 'Не получилось войти')), h('div', { class: 'panel' }, h('p', { class: 'notice' }, (e as Error).message), h('div', { class: 'row' }, button('Попробовать ещё раз', () => enterWithKey(secret, true)), button('Просто петь', () => go('sing'))))));
  }
}

store.onChange(() => { setSongs(choices()); redrawLibrary(); });
$('openLibrary').addEventListener('click', () => go('library'));
addEventListener('popstate', e => { void render((e.state as { to?: string } | null)?.to ?? 'sing'); });
// A link pasted into the address bar makes a history entry without our state; going back does not.
addEventListener('hashchange', () => { if (!history.state) useHash(location.hash.slice(1)); });
addEventListener('online', () => { void store.sync(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && account) void store.sync(); });
// While the list is open, a song added by the agent on the computer appears here by itself.
setInterval(() => { if (!document.hidden && navigator.onLine && account && (store.waitingCount() || where === 'library')) void store.sync(); }, 10_000);

startTrainer(choices());
const opened = location.hash.slice(1);
cleanAddress();
await restore();
await store.loadLocal();
if (location.pathname === '/oauth/authorize') { history.replaceState({ to: 'consent' }, ''); void render('consent'); }
else if (opened) useHash(opened);
void store.sync();
