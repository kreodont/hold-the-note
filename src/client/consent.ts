import { account, api, who } from './account.ts';
import { context, derive, randomToken, seal, sha256 } from '../shared/crypto.ts';
import { button, h, say } from './ui.ts';

/** The page an assistant opens to ask for access. The song key leaves here only wrapped by a one-time code. */
export async function consent(): Promise<HTMLElement> {
  const q = Object.fromEntries(new URLSearchParams(location.search));
  const { client, host, issuer } = await api<{ client: string; host: string; issuer: string }>('POST', '/api/oauth/check', q);
  const answer = (params: Record<string, string>) => {
    const to = new URL(q.redirect_uri!);
    for (const [k, v] of Object.entries({ ...params, ...(q.state ? { state: q.state } : {}), iss: issuer })) to.searchParams.set(k, v);
    location.assign(to.href);
  };
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  return h('div', {},
    h('div', { class: 'top' }, h('h1', {}, 'Подключить агента')),
    h('div', { class: 'panel' },
      h('p', {}, `${client} просит доступ к твоим песням${who().label ? `, ${who().label}` : ''}.`),
      h('p', { class: 'muted' }, local ? 'Ответ уйдёт программе на этом компьютере. Разрешай, только если ты сам только что её подключал.' : `Ответ уйдёт на ${host}. Разрешай, только если ты сам только что начал подключение там.`),
      h('p', {}, 'Он сможет читать, добавлять, менять и удалять твои песни и делиться ими. Песни других людей ему не видны.'),
      h('p', { class: 'muted' }, 'Отключить его можно в любой момент: «Мои песни», раздел «Подключить агента».'),
      h('div', { class: 'row' }, button('Разрешить', async () => {
        const code = randomToken();
        await api('POST', '/api/oauth/approve', { ...q, code_hash: await sha256(code), wrapped: await seal(await derive(code, 'wrap'), context.grant, { vault: account!.vault }) });
        say('Готово, возвращаю обратно');
        answer({ code });
      }, 'primary'), button('Не разрешать', () => answer({ error: 'access_denied' })))));
}
