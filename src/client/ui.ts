type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

/** Elements are built from text nodes only, so a song title can never become markup. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = v as string;
    else if (k in el && k !== 'list') (el as unknown as Props)[k] = v;
    else el.setAttribute(k, String(v));
  }
  el.append(...children.filter((c): c is Node | string => c !== null && c !== undefined && c !== false));
  return el;
}
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function plural(n: number, one: string, few: string, many: string): string {
  const a = n % 100, b = n % 10;
  return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many}`;
}
export const notesText = (n: number) => plural(n, 'нота', 'ноты', 'нот');
export const phrasesText = (n: number) => plural(n, 'фраза', 'фразы', 'фраз');
export const dateText = (v: number | string) => new Date(v).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', ...(new Date(v).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });

let hideTimer: ReturnType<typeof setTimeout> | undefined;
export function say(text: string, bad = false) {
  const el = $('toast');
  el.textContent = text; el.className = bad ? 'bad' : ''; el.hidden = false;
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { el.hidden = true; }, bad ? 7000 : 3500);
}

/** Runs once at a time and shows a failure instead of swallowing it. */
export function button(label: string, work: () => unknown, cls = ''): HTMLButtonElement {
  const el = h('button', { class: cls, type: 'button' }, label);
  el.addEventListener('click', async () => {
    if (el.disabled) return;
    el.disabled = true;
    try { await work(); } catch (e) { say(e instanceof Error ? e.message : String(e), true); } finally { el.disabled = false; }
  });
  return el;
}
/** The first tap asks, the second one does it. */
export function dangerButton(label: string, sure: string, work: () => unknown): HTMLButtonElement {
  let armed = false;
  const el = button(label, async () => {
    if (!armed) { armed = true; el.textContent = sure; el.classList.add('danger'); setTimeout(() => { armed = false; el.textContent = label; el.classList.remove('danger'); }, 5000); return; }
    await work();
  });
  return el;
}

export async function copy(text: string) {
  try { await navigator.clipboard.writeText(text); say('Скопировано'); }
  catch { say('Не получилось скопировать. Нажми на ссылку и удерживай.', true); }
}
export function linkBox(url: string, text: string, label = 'Отправить'): HTMLElement {
  const field = h('input', { class: 'link', readOnly: true, value: url, 'aria-label': 'Ссылка' });
  field.addEventListener('focus', () => field.select());
  const share = 'share' in navigator && button(label, async () => {
    try { await navigator.share({ text: text + '\n' + url }); } catch (e) { if ((e as Error).name !== 'AbortError') throw e; }
  }, 'primary');
  return h('div', { class: 'linkbox' }, field, h('div', { class: 'row' }, share, button('Скопировать', () => copy(url), share ? '' : 'primary')));
}
