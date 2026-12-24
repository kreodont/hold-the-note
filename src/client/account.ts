import { accountFrom, randomToken, type Account } from '../shared/crypto.ts';

const REFUSED = 'htn-refused', SECRET = 'htn-secret', NEXT = 'htn-secret-next', INVITED = 'htn-secret-invited', WHO = 'htn-who';
export let account: Account | null = null;
/** Why the server no longer accepts the key of this device; empty while it does. Kept, so the trainer stays closed after a reload. */
export let refused = localStorage.getItem(REFUSED) ?? '';
export const entered = () => !!account && !refused;
let listener = () => {};
export const onRefused = (f: () => void) => { listener = f; };
function setRefused(code: string) {
  if (code === refused) return;
  refused = code;
  if (code) { localStorage.setItem(REFUSED, code); listener(); } else localStorage.removeItem(REFUSED);
}
export const refusedText = () => refused && TEXT[refused]!;
export type Who = { label: string; owner: boolean };
export const who = (): Who => JSON.parse(localStorage.getItem(WHO) ?? '{"label":"","owner":false}') as Who;

const TEXT: Record<string, string> = {
  unknown_key: 'Этот ключ больше не подходит. Если ты менял ключ на другом устройстве, открой новую личную ссылку.',
  access_withdrawn: 'Доступ отключён. Напиши тому, кто тебя пригласил.',
  invite_unknown: 'Такого приглашения нет или его отозвали. Попроси новое.',
  invite_used: 'По этому приглашению уже вошли. Если это был ты, открой свою личную ссылку. Если нет, попроси новое приглашение.',
  choir_closed: 'Эта ссылка хора больше не действует. Попроси новую в чате хора.',
  choir_full: 'По этой ссылке вошло уже слишком много людей. Напиши тому, кто её прислал.',
  invite_expired: 'Приглашение устарело: оно действует 14 дней. Попроси новое.',
  not_found: 'Ссылка не работает: её отключили или она неполная.',
  library_full: 'Больше песен не помещается. Удали что-нибудь ненужное.',
  too_many_requests: 'Слишком много запросов подряд. Подожди минуту.',
  changed_elsewhere: 'Что-то изменилось на другом устройстве. Обнови страницу и повтори.',
  too_large: 'Песня слишком большая.',
  too_many_assistants: 'Слишком много подключённых агентов. Отключи ненужных.',
};
export class ApiError extends Error {
  readonly status: number; readonly code: string;
  constructor(status: number, code: string) { super(TEXT[code] ?? `Сервер не принял запрос (${code}).`); this.status = status; this.code = code; }
}
export class Offline extends Error { constructor() { super('Нет связи с сервером. Попробуй ещё раз, когда появится интернет.'); } }

export async function api<T = void>(method: string, path: string, body?: unknown, auth = account?.auth): Promise<T> {
  let res: Response, text: string;
  try {
    res = await fetch(path, {
      method, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(30_000),
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    text = await res.text();
  } catch { throw new Offline(); }
  let data: any = null;
  try { data = text ? JSON.parse(text) : undefined; } catch { throw new Offline(); }
  // A proxy in front answers 502..504 while the server restarts: the same as no connection.
  if (res.status >= 502 && res.status <= 504) throw new Offline();
  // Not while the key is being changed: the old one may already be gone, and restore() sorts that out.
  const own = !!auth && auth === account?.auth && !localStorage.getItem(NEXT), code = res.ok ? '' : data?.error ?? String(res.status);
  if (own && (res.ok || code === 'unknown_key' || code === 'access_withdrawn')) setRefused(code);
  if (!res.ok) throw new ApiError(res.status, code);
  return data as T;
}

export async function restore() {
  const next = localStorage.getItem(NEXT);
  if (next) {
    // The key was being changed when the connection broke: ask the server which one is valid now.
    const candidate = await accountFrom(next);
    try { await api('GET', '/api/me', undefined, candidate.auth); localStorage.setItem(SECRET, next); localStorage.removeItem(NEXT); }
    catch (e) { if (e instanceof ApiError && e.status === 401) localStorage.removeItem(NEXT); }
  }
  const secret = localStorage.getItem(SECRET);
  account = secret ? await accountFrom(secret) : null;
}

/** The key is made here and kept before asking, so a lost answer can be repeated safely. */
export const claim = (invite: string) => enter('/api/claim', { invite });
/** A second tab may have entered meanwhile; one phone gets one library. */
export async function joinChoir(choir: string, label: string) {
  if (!refused && localStorage.getItem(SECRET)) await restore();
  else await enter('/api/choir/join', { choir, label });
}
async function enter(path: string, body: object): Promise<void> {
  let secret = localStorage.getItem(INVITED);
  if (!secret) localStorage.setItem(INVITED, secret = randomToken());
  const fresh = await accountFrom(secret);
  const me = await api<Who>('POST', path, { ...body, auth: fresh.auth }, '');
  adopt(fresh, me);
  localStorage.removeItem(INVITED);
}
export async function signIn(secret: string): Promise<Who> {
  const candidate = await accountFrom(secret);
  const me = await api<Who>('GET', '/api/me', undefined, candidate.auth);
  adopt(candidate, me);
  return me;
}
function adopt(a: Account, me: Who) {
  if (account && account.secret !== a.secret) forgetLocal();
  localStorage.setItem(SECRET, a.secret); localStorage.setItem(WHO, JSON.stringify(me));
  account = a; setRefused('');
  void navigator.storage?.persist?.();
}
export function prepareNewKey(): string { const s = randomToken(); localStorage.setItem(NEXT, s); return s; }
export const dropNewKey = () => localStorage.removeItem(NEXT);
export function acceptNewKey(a: Account) { localStorage.setItem(SECRET, a.secret); localStorage.removeItem(NEXT); account = a; setRefused(''); }
export function forgetLocal() {
  for (const k of Object.keys(localStorage)) if (k.startsWith('htn-')) localStorage.removeItem(k);
  account = null;
}
export const personalLink = () => `${location.origin}/#k=${account!.secret}`;
