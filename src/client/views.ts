import { api, claim, forgetLocal, joinChoir, personalLink, refusedText, who } from './account.ts';
import * as store from './store.ts';
import { formatSong, parseSong, songStats, type Song } from '../shared/song.ts';
import { button, copy, dangerButton, dateText, h, linkBox, notesText, phrasesText, plural, say } from './ui.ts';

export type Go = (where: string) => void;
const stats = (song: Song) => { const s = songStats(song); return `${phrasesText(s.phrases)}, ${notesText(s.notes)}`; };
const head = (title: string, back: () => void, label = '← Назад') => h('div', { class: 'top' }, h('h1', {}, title), button(label, back));
const input = (label: string, props: object = {}) => h('input', { type: 'text', maxLength: 60, 'aria-label': label, ...props });

/** Telegram and similar apps open links in their own window with separate storage and often no microphone. */
export const insideAnotherApp = () => /Telegram|WhatsApp|Viber|Instagram|FBAN|FBAV|Line\/|; wv\)/i.test(navigator.userAgent) || 'TelegramWebviewProxy' in window || 'TelegramWebview' in window
  || (/iPhone|iPad/.test(navigator.userAgent) && !/Safari\//.test(navigator.userAgent) && !(navigator as { standalone?: boolean }).standalone);

const ordinaryBrowser = () => /Android/.test(navigator.userAgent) ? 'Chrome' : 'Safari';

/** The only thing a stranger sees. */
export function welcome(use: (hash: string) => void, why: 'agent' | 'share' | ''): HTMLElement {
  const field = input('Ссылка', { maxLength: 300, placeholder: 'Вставь ссылку сюда', autocomplete: 'off', autocapitalize: 'off', spellcheck: false });
  return h('div', {}, h('div', { class: 'top' }, h('h1', {}, why === 'agent' ? 'Подключить агента' : 'Держи ноту')),
    refusedText() && h('p', { class: 'notice' }, refusedText()),
    h('div', { class: 'panel' },
      why === 'agent' ? h('p', {}, 'Осталось войти: в этом браузере твоих песен ещё нет. Вставь свою личную ссылку. Она лежит на телефоне: «Настройки», «Мои песни», «Мой ключ», оттуда её можно переслать себе.')
        : why === 'share' ? h('p', {}, 'С тобой поделились. Сначала войди, потом всё откроется само.')
        : h('p', {}, 'Тренажёр для хора: слушаешь свою ноту, поёшь и видишь, попал ли.'),
      why !== 'agent' && h('p', {}, 'Чтобы войти, вставь свою личную ссылку.'),
      field, h('div', { class: 'row' }, button('Войти', () => {
        const hash = /#([ick]=[A-Za-z0-9_-]{43})\s*$/.exec(field.value.trim())?.[1];
        if (!hash) throw new Error('Это не похоже на приглашение или личную ссылку. Скопируй её целиком.');
        use(hash);
      }, 'primary')),
      why !== 'agent' && h('p', { class: 'muted' }, 'Не помнишь, где она? Поищи в «Избранном» Telegram слова «Держи ноту». Здесь впервые? Открой приглашение из чата хора.')));
}

export function inviteScreen(token: string, go: Go, done: () => void): HTMLElement {
  const panel = h('div', { class: 'panel' });
  const enter = async () => {
    panel.replaceChildren(h('p', {}, 'Открываю…'));
    try { await claim(token); done(); }
    catch (e) { panel.replaceChildren(h('p', { class: 'notice' }, (e as Error).message), h('div', { class: 'row' }, button('Попробовать ещё раз', enter), button('Назад', () => go('sing')))); }
  };
  if (insideAnotherApp()) {
    panel.append(h('p', {}, 'Ссылка открылась внутри другого приложения. Лучше открыть её в Safari или Chrome: там твои песни не потеряются и заработает микрофон.'),
      h('div', { class: 'row' }, button('Скопировать приглашение', () => copy(`${location.origin}/#i=${token}`), 'primary'), button('Войти здесь', enter)));
  } else void enter();
  return h('div', {}, h('div', { class: 'top' }, h('h1', {}, 'Приглашение')), panel);
}

export function choirScreen(token: string, done: () => void): HTMLElement {
  const link = store.choirLink(token), name = input('Как тебя зовут', { placeholder: 'Имя', autocomplete: 'name' });
  // "Open in Safari" in the menu of a messenger takes the address as it is, so the invitation must be in it.
  history.replaceState(history.state, '', link);
  const enter = button('Войти', async () => {
    if (!name.value.trim()) { name.focus(); throw new Error('Напиши своё имя.'); }
    await joinChoir(token, name.value);
    done();
  }, 'primary wide');
  name.addEventListener('keydown', e => { if (e.key === 'Enter') enter.click(); });
  return h('div', {}, h('div', { class: 'top' }, h('h1', {}, 'Держи ноту')),
    h('div', { class: 'panel' },
      h('p', {}, 'Тренажёр для хора: слушаешь свою ноту, поёшь и видишь, попал ли.'),
      insideAnotherApp() && h('div', { class: 'notice' }, `Лучше открой эту страницу в ${ordinaryBrowser()}: здесь микрофон может не работать, а вход может не запомниться.`, h('div', { class: 'row' }, button('Скопировать приглашение', () => copy(link)))),
      h('label', { class: 'field' }, 'Как тебя зовут'), name, enter,
      h('p', { class: 'muted' }, 'Уже есть свой кабинет? Открой свою личную ссылку, а здесь появится новый, пустой.')));
}

/** With `next` it is the first screen of a newcomer: save the link, and only then sing. */
export function keyScreen(go: Go, next?: () => void): HTMLElement {
  const link = personalLink();
  // While this screen is open the address is the personal link itself, so a bookmark or a home
  // screen icon made now opens straight into this library.
  history.replaceState(history.state, '', link);
  const note = 'Моя личная ссылка в «Держи ноту», никому не показывать:';
  if (next) return h('div', { class: 'first' },
    h('div', { class: 'panel' },
      h('h1', {}, 'Сохрани свою личную ссылку'),
      h('p', {}, 'По ней ты вернёшься в свой кабинет, даже с другого телефона. Отправь её себе, например в «Избранное» Telegram.'),
      linkBox(link, note, 'Поделиться'),
      h('p', { class: 'muted' }, 'Другим не пересылай: это ключ от твоего кабинета.'),
      h('p', { class: 'muted' }, 'Если потеряешь её и браузер тебя забудет, вернуть кабинет не сможет никто. По ссылке хора войдёшь заново, как новый человек, без своих песен.')),
    button('Петь →', next, 'wide'));
  return h('div', {}, head('Мой ключ', () => go('library')),
    h('div', { class: 'panel' },
      h('h2', {}, 'Личная ссылка'),
      h('p', {}, 'Это ключ от твоих песен. Отправь её себе, например в «Избранное» в Telegram, или добавь эту страницу в закладки.'),
      h('p', {}, 'Она понадобится, чтобы войти на другом устройстве, если телефон потеряется или если браузер тебя забудет. Safari стирает данные сайта, на который не заходили неделю. Тогда просто открой эту ссылку, и все песни вернутся.'),
      linkBox(link, note),
      h('p', { class: 'notice' }, 'Не пересылай её другим: у кого ссылка, у того и песни. Восстановить её за тебя не сможет никто, даже владелец сайта.')),
    h('div', { class: 'panel' }, h('h2', {}, 'Если ссылку увидел чужой'),
        h('p', { class: 'muted' }, 'Смена ключа отключит старую ссылку, другие устройства и агентов. Песни останутся.'),
        h('div', { class: 'row' }, dangerButton('Сменить ключ', 'Точно сменить?', async () => { await store.changeKey(); say('Ключ сменён. Сохрани новую ссылку.'); go('key'); }),
          dangerButton('Выйти на этом устройстве', store.waitingCount() ? 'Неотправленные песни пропадут. Выйти?' : 'Ссылка сохранена? Выйти', () => { forgetLocal(); go('leave'); }))));
}

export function library(go: Go): HTMLElement {
  const take = (song: Song) => button('Взять себе', async () => { if (store.alreadyHave(song)) { say('Такая песня у тебя уже есть'); return; } await store.saveSong(null, song); say('Песня теперь в твоих'); });
  const mine = store.songs.map(({ id, song, waiting }) => {
    const share = h('div');
    return h('div', { class: 'item' }, h('div', { class: 'name' }, song.title), h('div', { class: 'cap' }, stats(song), waiting && h('span', { class: 'warn' }, ' · ещё не отправлена')),
      h('div', { class: 'row' }, button('Петь', () => go('sing:' + id), 'primary'), button('Изменить', () => go('edit:' + id)),
        button('Поделиться', () => {
          if (share.childElementCount) { share.replaceChildren(); return; }
          share.replaceChildren(h('div', { class: 'row' }, button('Ссылкой', async () => {
            const link = await store.shareByLink(song);
            share.replaceChildren(h('p', { class: 'cap' }, 'По ссылке другой участник возьмёт себе копию. Отключить её можно ниже, в «Выданных ссылках».'), linkBox(link, `«${song.title}» в «Держи ноту»:`));
            void loadLinks();
          }), ...store.groups.map(g => button(`Группе «${g.name}»`, async () => { await store.shareWithGroup(g, id, song); say(`Песня теперь у группы «${g.name}»`); }))));
        }),
        dangerButton('Удалить', 'Точно удалить?', () => store.removeSong(id))), share);
  });
  const common = store.common.map(({ id, song }) => h('div', { class: 'item' }, h('div', { class: 'name' }, song.title), h('div', { class: 'cap' }, `Общая для хора · ${stats(song)}`), h('div', { class: 'row' }, button('Петь', () => go('sing:' + id)))));
  const links = h('div', { class: 'panel', hidden: true });
  const loadLinks = async () => {
    const shares = await store.myShares().catch(() => []);
    links.hidden = !shares.length;
    links.replaceChildren(h('h2', {}, 'Выданные ссылки'), ...shares.map(s => h('div', { class: 'item' }, h('div', { class: 'name' }, s.title), h('div', { class: 'cap' }, dateText(s.created_at)),
      h('div', { class: 'row' }, button('Скопировать', () => copy(store.shareLink(s))), dangerButton('Отключить', 'Точно отключить?', async () => { await store.revokeShare(s.id); say('Ссылка больше не работает. Уже взятые копии останутся.'); await loadLinks(); })))));
  };
  void loadLinks();
  return h('div', {}, head('Мои песни', () => go('sing'), '← Петь'),
    store.trouble && h('p', { class: 'notice' }, store.trouble),
    store.unreadable > 0 && h('p', { class: 'notice' }, `Не открылось записей: ${store.unreadable}. Возможно, ключ меняли на другом устройстве.`),
    h('div', { class: 'panel' }, !mine.length && h('p', {}, 'Здесь будут твои песни. Их видишь только ты. Песню добавит твой агент: пришли ему ноты и попроси.'), ...mine, ...common,
      h('div', { class: 'row' }, button('Подключить агента', () => go('agent'), mine.length ? '' : 'primary'), button('Вписать ноты руками', () => go('new')))),
    ...store.groups.map(g => groupPanel(g, go, take)),
    links,
    h('div', { class: 'row' }, button('Мой ключ', () => go('key')), button('Новая группа', () => go('group'))));
}

export function songField(mine: store.MySong | undefined, go: Go): HTMLElement {
  const field = h('textarea', { value: mine ? formatSong(mine.song) : 'Название: \n\n[Куплет]\n', 'aria-label': 'Песня', spellcheck: false, autocapitalize: 'off', autocomplete: 'off' });
  const mistakes = h('ul', { class: 'mistakes', role: 'alert' });
  return h('div', {}, h('div', { class: 'top' }, h('h1', {}, mine ? 'Изменить песню' : 'Новая песня')),
    h('div', { class: 'panel' }, h('details', { class: 'settings' }, h('summary', {}, 'Как писать'),
      h('pre', {}, 'Название: Гамма (альт)\nТемп: 104\n\n[Куплет]\nБу-дем петь вмес-те\nC4 D4 E4 F4 G4:2'),
      h('p', { class: 'muted' }, 'Строка слов по слогам, под ней столько же нот. C4 это до первой октавы, дальше D E F G A B, диез #, бемоль b. Слог тянется на лишнюю ноту: поставь после него ~. Нота вдвое длиннее: G4:2, вдвое короче: G4:0.5. Темп это число четвертей в минуту, без него 96. Между фразами пустая строка.')),
      field, mistakes),
    h('div', { class: 'actionbar' }, button('Отмена', () => history.back()), button('Сохранить', async () => {
      const { song, errors } = parseSong(field.value);
      mistakes.replaceChildren(...errors.map(e => h('li', {}, e)));
      if (!song) { mistakes.scrollIntoView({ block: 'center' }); return; }
      await store.saveSong(mine?.id ?? null, song);
      say('Сохранено');
      history.back();
    }, 'primary')));
}

function groupPanel(g: store.Group, go: Go, take: (s: Song) => HTMLElement): HTMLElement {
  const box = h('div');
  return h('div', { class: 'panel' }, h('h2', {}, `Группа «${g.name}»`), h('div', { class: 'cap' }, plural(g.members.length, 'участник', 'участника', 'участников')),
    !g.songs.length && h('p', { class: 'muted' }, 'Пока пусто. Нажми «Поделиться» у своей песни и выбери эту группу.'),
    ...g.songs.map(s => h('div', { class: 'item' }, h('div', { class: 'name' }, s.song.title), h('div', { class: 'cap' }, stats(s.song)),
      h('div', { class: 'row' }, button('Петь', () => go(`sing:${g.id}/${s.id}`)), !s.mine && take(s.song), (s.mine || g.owner) && dangerButton('Убрать из группы', 'Точно убрать?', () => store.removeFromGroup(g, s.id))))),
    h('div', { class: 'row' }, button('Участники и ссылка', () => {
      if (box.childElementCount) { box.replaceChildren(); return; }
      box.replaceChildren(g.owner ? linkBox(store.groupLink(g), `Группа «${g.name}» в «Держи ноту»:`) : h('p', { class: 'cap' }, 'Звать новых может тот, кто создал группу.'),
        ...g.members.map(m => h('div', { class: 'item' }, h('div', { class: 'name' }, m.name + (m.me ? ' (ты)' : '')), g.owner && !m.me && h('div', { class: 'row' }, dangerButton('Исключить', 'Исключить и сменить ссылку?', () => store.renewGroupLink(g, m.id))))),
        h('div', { class: 'row' }, g.owner && dangerButton('Сменить ссылку', 'Старая перестанет работать. Сменить?', () => store.renewGroupLink(g)),
          dangerButton(g.owner ? 'Удалить группу' : 'Выйти из группы', g.owner ? 'Удалить у всех?' : 'Точно выйти?', () => store.leaveGroup(g))));
    })), box);
}
export function newGroup(go: Go): HTMLElement {
  const name = input('Название группы', { placeholder: 'Альты' }), me = input('Как тебя увидят', { value: who().label });
  return h('div', {}, head('Новая группа', () => go('library')), h('div', { class: 'panel' },
    h('p', { class: 'muted' }, 'Песни, которыми ты поделишься с группой, увидят все её участники. Остальные твои песни не видны.'),
    h('label', { class: 'field' }, 'Название'), name, h('label', { class: 'field' }, 'Как тебя увидят участники'), me,
    h('div', { class: 'row' }, button('Создать', async () => { if (!name.value.trim()) throw new Error('Напиши название.'); await store.createGroup(name.value.trim(), me.value.trim() || 'без имени'); say('Группа готова. Ссылка для участников внутри неё.'); go('library'); }, 'primary'))));
}
export async function groupInvite(id: string, join: string, key: string, go: Go): Promise<HTMLElement> {
  const g = await store.lookAtGroup(id, join, key), me = input('Как тебя увидят', { value: who().label });
  return h('div', {}, head(`Группа «${g.name}»`, () => go('library')), h('div', { class: 'panel' }, g.member ? h('p', {}, 'Ты уже в этой группе.') : h('div', {},
    h('p', {}, 'Тебя зовут в группу. Ты увидишь её песни, а участники увидят твоё имя.'), h('label', { class: 'field' }, 'Как тебя увидят участники'), me,
    h('div', { class: 'row' }, button('Вступить', async () => { await store.joinGroup(id, join, key, me.value.trim() || 'без имени'); say('Ты в группе'); go('library'); }, 'primary')))));
}
export async function sharedSong(id: string, key: string, go: Go): Promise<HTMLElement> {
  const song = await store.openShared(id, key), have = store.alreadyHave(song);
  return h('div', {}, head('С тобой поделились', () => go('library')), h('div', { class: 'panel' }, h('div', { class: 'name' }, song.title), h('p', { class: 'muted' }, stats(song)),
    h('div', { class: 'row' }, have ? button('Уже у тебя. Петь', () => go('sing:' + have.id), 'primary') : button('Забрать себе и петь', async () => { const mine = await store.saveSong(null, song); say('Песня теперь в твоих'); go('sing:' + mine); }, 'primary'))));
}

export async function agent(go: Go): Promise<HTMLElement> {
  const { url, assistants } = await api<{ url: string; assistants: { id: string; client: string; created_at: number; last_day: string }[] }>('GET', '/api/assistants');
  const site = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noreferrer' }, text), keyBox = h('div'), ask = 'Добавь в «Держи ноту» мою партию из этих нот.';
  const steps = (name: string, ...items: (Node | string)[][]) => h('details', { class: 'settings item' }, h('summary', {}, name), h('ol', { class: 'steps' }, ...items.map(i => h('li', {}, ...i))));
  const claude = steps('Claude', ['Открой ', site('https://claude.ai/customize/connectors', 'claude.ai, раздел Connectors'), '.'], ['Нажми Add, потом Add custom connector.'], ['Вставь адрес, нажми Continue, потом Add. Остальное не меняй.'], ['Нажми Connect. Откроется эта страница, нажми «Разрешить».']);
  claude.append(h('p', { class: 'cap' }, 'Подходит любой тариф, даже бесплатный, но на бесплатном можно держать только одно такое подключение. В рабочем Claude (Team, Enterprise) адрес добавляет владелец.')); claude.open = true;
  const gpt = steps('ChatGPT', ['Открой ', site('https://chatgpt.com/plugins', 'chatgpt.com/plugins'), ' в браузере на компьютере, в приложении этого нет.'], ['Нажми плюс, потом Add custom MCP server.'], ['Впиши название «Держи ноту», вставь адрес, выбери OAuth, поставь галочку согласия, нажми Create as a plugin.'], ['Когда откроется эта страница, нажми «Разрешить».'], ['Включи плагин (Install). В новом чате набери @ и выбери «Держи ноту».']);
  gpt.append(h('p', { class: 'cap' }, 'Полностью работает на Business, Enterprise и Edu, там адрес добавляет администратор. На Pro ChatGPT, скорее всего, сможет только читать песни. На Plus, Go и бесплатном OpenAI этого не обещает: если кнопки нет, значит, нельзя. Тогда проще взять бесплатный Claude.'));
  const other = h('details', { class: 'settings item' }, h('summary', {}, 'Другой агент'), h('p', {}, 'Обычно хватает адреса: агент сам откроет эту страницу за разрешением. Если он просит ключ, создай его здесь.'),
    h('div', { class: 'row' }, button('Создать ключ', async () => {
      const key = await store.newAgentKey();
      keyBox.replaceChildren(h('p', { class: 'notice' }, 'Ключ показан один раз. Он открывает твои песни, давай его только своему агенту.'), linkBox(key, 'Ключ:'),
        h('p', { class: 'cap' }, 'Куда вставить: заголовок Authorization, перед ключом слово Bearer. Для Claude Code готовая команда:'),
        h('pre', {}, `claude mcp add --transport http hold-the-note ${url} --header "Authorization: Bearer ${key}"`));
    })), keyBox);
  return h('div', {}, head('Мой агент', () => go('library')),
    h('div', { class: 'panel' }, h('p', {}, 'Claude, ChatGPT или другой помощник сам разложит ноты по слогам и положит песню сюда. Подключить его нужно один раз, удобнее с компьютера.'),
      h('p', { class: 'muted' }, 'Если ты сейчас на телефоне: открой на компьютере свою личную ссылку, она в разделе «Мой ключ», и продолжай там.')),
    h('div', { class: 'panel' }, h('h2', {}, '1. Скопируй адрес'), linkBox(url, 'Адрес для агента:')),
    h('div', { class: 'panel' }, h('h2', {}, '2. Вставь его агенту'), claude, gpt, other),
    h('div', { class: 'panel' }, h('h2', {}, '3. Пришли ему ноты и попроси'), h('pre', {}, ask), h('div', { class: 'row' }, button('Скопировать', () => copy(ask))), h('p', { class: 'muted' }, 'Песня появится в «Моих песнях» сама.')),
    h('div', { class: 'panel' }, h('h2', {}, 'Подключённые'), !assistants.length && h('p', { class: 'muted' }, 'Пока никого.'),
      ...assistants.map(a => h('div', { class: 'item' }, h('div', { class: 'name' }, a.client), h('div', { class: 'cap' }, `Подключён ${dateText(a.created_at)}, последний раз ${dateText(a.last_day)}`),
        h('div', { class: 'row' }, dangerButton('Отключить', 'Точно отключить?', async () => { await api('DELETE', `/api/assistants/${a.id}`); go('agent'); }))))));
}

type Person = { id: string; label: string; created_at: number; joined_at: number | null; last_day: string | null; me: boolean; state: 'waiting' | 'active' | 'withdrawn' | 'expired' };
export async function people(go: Go): Promise<HTMLElement> {
  const { people: list, choir } = await api<{ people: Person[]; choir: store.Choir | null }>('GET', '/api/people'), token = choir && await store.openChoir(choir), name = input('Для кого приглашение', { placeholder: 'Имя' }), made = h('div');
  const about = (p: Person) => p.state === 'waiting' ? `Приглашение от ${dateText(p.created_at)}, ещё не открыто` : p.state === 'expired' ? 'Приглашение устарело' : p.state === 'withdrawn' ? 'Доступ отозван' : `С ${dateText(p.joined_at!)}, последний раз ${dateText(p.last_day!)}`;
  return h('div', {}, head('Приглашения', () => go('sing')),
    h('div', { class: 'panel' }, h('h2', {}, 'Ссылка для хора'),
      h('p', {}, 'Одна на всех. Каждый откроет её, впишет имя и получит свой кабинет. Отправь её только в чат хора.'),
      choir && (token ? linkBox(store.choirLink(token), 'Вход в «Держи ноту» для нашего хора:') : h('p', { class: 'notice' }, 'Ссылка работает, но показать её здесь нельзя: её создали с другим ключом. Можно заменить её на новую.')),
      choir && h('p', { class: 'cap' }, `Создана ${dateText(choir.created_at)}. Вошли: ${choir.used}, всего можно ${choir.limit}.`),
      !choir && h('div', { class: 'row' }, button('Создать ссылку', async () => { await store.newChoirLink(); go('people'); }, 'primary')),
      choir && h('div', { class: 'row' }, dangerButton('Заменить на новую', 'Старая перестанет пускать. Заменить?', async () => { await store.newChoirLink(); say('Готово. Старая ссылка больше не пускает.'); go('people'); }),
        dangerButton('Выключить', 'Точно выключить?', async () => { await api('DELETE', '/api/choir'); say('Ссылка больше не пускает.'); go('people'); })),
      choir && h('p', { class: 'muted' }, 'Кто уже вошёл, останется.')),
    h('details', { class: 'panel' }, h('summary', {}, 'Личное приглашение'), h('label', { class: 'field' }, 'Для кого'), name,
      h('div', { class: 'row' }, button('Создать приглашение', async () => {
        if (!name.value.trim()) throw new Error('Напиши имя, чтобы потом узнать человека в списке.');
        const { link } = await api<{ link: string }>('POST', '/api/people', { label: name.value });
        made.replaceChildren(h('p', { class: 'cap' }, `Ссылка для «${name.value.trim()}». Работает один раз и 14 дней, больше не покажется.`), linkBox(link, 'Приглашение в «Держи ноту»:'));
        name.value = '';
      })), made),
    h('div', { class: 'panel' }, h('h2', {}, plural(list.length, 'человек', 'человека', 'человек')), h('p', { class: 'muted' }, 'Песен здесь не видно: они зашифрованы ключами самих людей.'),
      choir && h('p', { class: 'muted' }, 'Если отзываешь доступ, замени и ссылку хора: по ней человек может войти заново.'),
      ...list.map(p => h('div', { class: 'item' }, h('div', { class: 'name' }, p.label + (p.me ? ' (ты)' : '')), h('div', { class: 'cap' }, about(p)),
        !p.me && p.state !== 'withdrawn' && h('div', { class: 'row' }, dangerButton('Отозвать', 'Навсегда. Точно?', async () => { await api('POST', `/api/people/${p.id}/withdraw`, {}); go('people'); }))))));
}
