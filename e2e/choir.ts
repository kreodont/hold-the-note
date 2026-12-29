// The way of a newcomer: a stranger sees only the door, the choir link lets in, the personal link is saved, then singing.
//   node e2e/choir.ts [chromium|webkit] [--shots DIR]
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { startApp } from './start.ts';

const args = process.argv.slice(2), shotsAt = args.indexOf('--shots'), shots = shotsAt >= 0 ? args[shotsAt + 1]! : 'e2e/out';
const engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-choir-')), mic = wav(join(tmp, 'mic.wav'));
mkdirSync(shots, { recursive: true });
const TELEGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

for (const f of ['index.html', 'app.js', 'app.css']) assert.ok(!/ёл-ка|Ёлочка-|а-ро-мат/.test(readFileSync(join('dist/public', f), 'utf8')), `the common song is in ${f}`);
assert.ok(!readdirSync('dist/public').some(f => f.endsWith('.map')));

async function scenario(engine: typeof chromium, width: number, height: number) {
  const tag = `${engine.name()}-${width}x${height}-choir`, { server, invite, origin } = await startApp('dist', join(tmp, tag + '.db'));
  const browser = await launch(engine, mic), problems: string[] = [];
  const phone = async (extra: object = {}) => {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ru-RU', ...extra });
    ctx.setDefaultTimeout(8_000);
    await ctx.addInitScript(() => { const w = window as any; w.sent = []; Object.defineProperty(navigator, 'share', { configurable: true, value: async (x: unknown) => { w.sent.push(x); } }); });
    ctx.on('page', p => p.on('pageerror', e => problems.push(e.message)));
    return ctx.newPage();
  };
  const shot = async (p: Page, name: string, full = false) => {
    await p.locator('#toast').waitFor({ state: 'hidden' }); await p.waitForTimeout(150);
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ': wider than the screen');
    await p.screenshot({ path: join(shots, `${tag}-${name}.png`), fullPage: full });
  };
  const click = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).first().click();
  const onScreen = (p: Page, name: string) => p.getByRole('button', { name, exact: true }).evaluate(e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; });
  const closed = async (p: Page) => {
    await p.getByLabel('Ссылка').waitFor();
    assert.equal(await p.locator('#trainer').isVisible(), false);
    assert.doesNotMatch(await p.locator('body').innerText(), /лочка|Мои песни|Начать/);
    assert.equal(await p.locator('#song option').count(), 0);
  };
  try {
    // A stranger, by any address.
    const stranger = await phone(), asked: string[] = [];
    stranger.on('response', r => { if (r.url().includes('/api/')) asked.push(`${r.status()} ${r.url()}`); });
    for (const path of ['/', '/#elochka', '/#song=elochka', '/#c=short']) { await stranger.goto('about:blank'); await stranger.goto(origin + path); await closed(stranger); }
    assert.deepEqual(asked, [], 'nothing is even asked for');
    await shot(stranger, '01-stranger');

    // The owner makes the link.
    const me = await phone();
    await me.goto(invite); await click(me, 'Петь →'); await click(me, 'Настройки'); await click(me, 'Приглашения');
    await me.getByText('Ссылка для хора').waitFor(); await shot(me, '02-owner-no-link');
    await click(me, 'Создать ссылку');
    const linkField = me.locator('input.link').first(); await linkField.waitFor();
    const link = await linkField.inputValue(); assert.match(link, /#c=[\w-]{43}$/);
    await shot(me, '03-owner-link');

    // A newcomer.
    const anna = await phone();
    await anna.goto(link); await anna.getByLabel('Как тебя зовут').waitFor();
    assert.equal(await anna.getByText('Лучше открой').count(), 0);
    assert.equal(anna.url(), link, '"open in the browser" keeps the invitation');
    assert.ok(await onScreen(anna, 'Войти')); await shot(anna, '04-newcomer');
    await click(anna, 'Войти'); await anna.getByText('Напиши своё имя').waitFor();
    // The first answer is lost on the way, then a double tap.
    let lost = 0; await anna.route('**/api/choir/join', async r => { if (!lost++) { await r.fetch(); await r.abort(); } else await r.continue(); });
    await anna.getByLabel('Как тебя зовут').fill('Анна'); await click(anna, 'Войти');
    await anna.getByText('Нет связи с сервером').waitFor();
    await anna.getByRole('button', { name: 'Войти', exact: true }).evaluate(e => { (e as HTMLElement).click(); (e as HTMLElement).click(); });
    await anna.getByText('Сохрани свою личную ссылку').waitFor();
    for (const b of ['Поделиться', 'Скопировать', 'Петь →']) assert.ok(await onScreen(anna, b), b + ' is off the screen');
    const personal = await anna.locator('input.link').inputValue(); assert.match(personal, /#k=/); assert.equal(anna.url(), personal);
    await shot(anna, '05-save-link');
    await click(anna, 'Поделиться'); assert.ok((await anna.evaluate(() => (window as any).sent[0].text)).endsWith(personal));
    await click(anna, 'Петь →');
    await anna.locator('#start').waitFor(); await anna.locator('#modeSong').click();
    await anna.getByText('Ёлочка-ёлка, лесной аромат (альт) · Куплет').waitFor(); assert.equal(await anna.locator('#song option').count(), 1);
    await shot(anna, '06-singing');
    await anna.locator('#start').click(); await anna.locator('.chip.done').first().waitFor({ timeout: 20_000 }); await anna.locator('#start').click();
    await anna.goto('about:blank'); await anna.goto(origin); await anna.locator('#start').waitFor(); // remembered
    await anna.goto('about:blank'); await anna.goto(link); await anna.getByText('Это уже твой кабинет').waitFor(); await anna.getByText('Здесь будут твои песни').waitFor(); assert.match((await anna.locator('.item .name').allInnerTexts()).join('|'), /^Ёлочка-ёлка[^|]*$/); await shot(anna, '06b-library');

    // The second one, from a window of a messenger; then two open tabs.
    const bella = await phone({ userAgent: TELEGRAM });
    await bella.goto(link); await bella.getByText('Лучше открой эту страницу в Safari').waitFor();
    assert.ok(await onScreen(bella, 'Войти')); await shot(bella, '07-messenger');
    const tab = await bella.context().newPage(); await tab.goto(link);
    await bella.getByLabel('Как тебя зовут').fill('Белла'); await bella.getByLabel('Как тебя зовут').press('Enter'); await bella.getByText('Сохрани свою').waitFor();
    await tab.getByLabel('Как тебя зовут').fill('Белла'); await click(tab, 'Войти'); await tab.getByText('Сохрани свою').waitFor();
    assert.equal(await tab.locator('input.link').inputValue(), await bella.locator('input.link').inputValue());

    // The owner sees two people, replaces the link, puts one out.
    await click(me, '← Назад'); await click(me, 'Настройки'); await click(me, 'Приглашения'); await me.getByText('Вошли: 2').waitFor();
    assert.deepEqual(await me.locator('.item .name').allInnerTexts(), ['Белла', 'Анна', 'Владелец (ты)']);
    await shot(me, '08-owner-people', true);
    await click(me, 'Заменить на новую'); await click(me, 'Старая перестанет пускать. Заменить?'); await me.getByText('Вошли: 0').waitFor();
    const link2 = await linkField.inputValue(); assert.notEqual(link2, link);
    const late = await phone(); await late.goto(link); await late.getByLabel('Как тебя зовут').fill('Поздно'); await click(late, 'Войти');
    await late.getByText('больше не действует').waitFor(); await late.screenshot({ path: join(shots, `${tag}-09-old-link.png`) });
    await anna.goto('about:blank'); await anna.goto(origin); await anna.locator('#start').waitFor();
    const row = me.locator('.item', { hasText: 'Анна' }); await row.getByRole('button', { name: 'Отозвать' }).click(); await row.getByRole('button', { name: 'Навсегда. Точно?' }).click();
    await row.getByText('Доступ отозван').waitFor();
    await anna.reload(); await anna.getByText('Доступ отключён').waitFor(); assert.equal(await anna.locator('#trainer').isVisible(), false);
    await anna.reload(); await anna.getByText('Доступ отключён').waitFor(); await shot(anna, '10-withdrawn');

    // A changed key still shows the link; switched off, it is gone.
    await click(me, '← Назад'); await click(me, 'Настройки'); await click(me, 'Мои песни'); await click(me, 'Мой ключ'); const old = me.url(); await click(me, 'Сменить ключ'); await click(me, 'Точно сменить?'); await me.waitForFunction(o => location.href !== o, old);
    await click(me, '← Назад'); await click(me, '← Петь'); await click(me, 'Настройки'); await click(me, 'Приглашения'); await linkField.waitFor(); assert.equal(await linkField.inputValue(), link2);
    await click(me, 'Выключить'); await click(me, 'Точно выключить?'); await me.getByRole('button', { name: 'Создать ссылку' }).waitFor();
    await late.goto('about:blank'); await late.goto(link2); await late.getByLabel('Как тебя зовут').fill('Поздно'); await click(late, 'Войти'); await late.getByText('больше не действует').waitFor();
    assert.deepEqual(problems, []);
    console.log(`${tag}: ALL PASSED`);
  } catch (e) {
    for (const [i, p] of browser.contexts().flatMap(c => c.pages()).entries()) await p.screenshot({ path: join(shots, `FAIL-${tag}-${i}.png`) }).catch(() => {});
    throw e;
  } finally { await browser.close(); server.kill(); }
}
const results = await Promise.allSettled(engines.flatMap(engine => ([[390, 844], [375, 667]] as const).map(([w, h]) => scenario(engine, w, h))));
rmSync(tmp, { recursive: true, force: true });
for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
