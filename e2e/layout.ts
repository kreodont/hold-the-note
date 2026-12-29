// The singing screen must fit every window without scrolling the page, before and during recording.
//   node e2e/layout.ts [chromium|webkit] [--shots DIR] [--dist DIR] [--look]     (--look: pictures only)
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { startApp } from './start.ts';

const args = process.argv.slice(2), option = (name: string, or: string) => args.includes(name) ? args[args.indexOf(name) + 1]! : or;
const shots = option('--shots', 'e2e/out'), dist = option('--dist', 'dist'), look = args.includes('--look');
const engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
// Phones whole and with the browser's bars showing, a phone on its side, laptops, a tall window.
const SIZES = [[390, 844], [390, 664], [375, 667], [375, 553], [360, 640], [360, 560], [844, 390], [844, 340], [667, 331], [768, 1024], [1280, 720], [1280, 600], [1440, 900], [913, 1256]] as const;
const LANES = 7; // windows open side by side, to finish sooner
const LONG = `Название: Очень длинное название песни для проверки экрана (второй альт)

[Припев после третьего куплета]
Здрав-ствуй-те, взрос-лы-е, празд-нич-ны-е све-чи
C4 D4 E4 F4 G4 F4 E4 D4 C4 D4 E4 F#4

${Array(10).fill('раз два три пять').join(' ')}
${Array(10).fill('C4 D4 E4 F4').join(' ')}
`;

/** Everything wrong with the screen as it is now. */
function wrong(): string[] {
  const out: string[] = [], root = document.getElementById('trainer')!, W = innerWidth, H = innerHeight;
  const page = document.scrollingElement!;
  if (page.scrollHeight > H || page.scrollWidth > W) out.push(`the page is ${page.scrollWidth}x${page.scrollHeight}`);
  scrollTo(0, 50); if (scrollY) out.push('the page scrolls'); scrollTo(0, 0);
  const name = (e: Element) => e.id || e.className || e.tagName, chips = document.getElementById('chips')!, box = chips.getBoundingClientRect();
  const shown = [...root.querySelectorAll<HTMLElement>('button, select, canvas, #needle, .scale, .big, .cap, .sub, .plot-title, #lyric')].filter(e => e.offsetParent && !e.closest('#settings'));
  for (const id of ['modeNote', 'modeSong', 'openSettings', 'songTitle', 'sung', 'cents', 'hold', 'needle', 'graph', 'overview', 'rTotal', 'rIn', 'rBest', 'rDev', 'play', 'start'])
    if (!shown.some(e => e.id === id)) out.push(`${id} is not shown`);
  if (shown.some(e => e.id === 'playSong') !== !!document.getElementById('modeSong')!.classList.contains('on')) out.push('the song button belongs to the song only');
  for (const e of shown) {
    const r = e.getBoundingClientRect(), chip = chips.contains(e);
    if (chip && !e.matches('.chip.now')) { if (e.matches('button') && r.height < 40) out.push(`chip is ${r.height}px high`); continue; }
    if (r.top < 0 || r.left < 0 || r.bottom > H + 0.5 || r.right > W + 0.5) out.push(`${name(e)} is outside the screen`);
    if (e.id === 'songTitle') { // a thin line, but the finger must hit it 40px high
      let from = r.top, to = r.bottom; const hit = (y: number) => e.contains(document.elementFromPoint(r.left + r.width / 2, y));
      while (hit(from - 1)) from--; while (hit(to + 1)) to++;
      if (to - from < 38) out.push(`the title can be hit only ${to - from}px high`);
    } else if (e.matches('button, select') && r.height < 40) out.push(`${name(e)} is ${r.height}px high`);
    if (e.closest('.actionbar')) { // four in a row: a finger hits each, the words stay whole and on one line
      const t = document.createRange(); t.selectNodeContents(e); const w = t.getBoundingClientRect();
      if (r.height < 44 || r.width < 44) out.push(`${name(e)} is only ${r.width}x${r.height}`);
      if (w.left < r.left + 2 || w.right > r.right - 2 || w.height > 30) out.push(`${name(e)}: the words do not fit in the button`);
    }
    if (e.matches('canvas') && r.height < 24) out.push(`${name(e)} is ${r.height}px high`);
    if (chip && (r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5)) out.push('the current syllable is hidden');
    if (e.matches('button') && e.scrollWidth > e.clientWidth + 1) out.push(`${name(e)}: the words do not fit`);
    // Nothing lies on top: the middle and the corners of the element belong to it. (The list of syllables itself
    // answers where Safari on a Mac shows its thin scrollbar.)
    for (const [x, y] of [[0.5, 0.5], [0.1, 0.2], [0.9, 0.8]] as const) {
      const at = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y);
      if (e.matches('button, select') && at && at !== e && at !== chips && !e.contains(at)) out.push(`${name(e)} is covered by ${name(at)}`);
    }
  }
  const captions = [...root.querySelectorAll<HTMLElement>('.scale span')].map(e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); });
  captions.forEach((r, i) => { if (!r.width) out.push('an empty caption under the scale'); if (i && r.left < captions[i - 1]!.right + 4) out.push('captions under the scale run into one another'); });
  const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (words.nextNode()) {
    const p = words.currentNode.parentElement!;
    if (words.currentNode.textContent!.trim() && p.offsetParent && parseFloat(getComputedStyle(p).fontSize) < 12) out.push(`${name(p)}: letters smaller than 12px`);
  }
  if (chips.childElementCount && chips.childElementCount <= 12 && chips.offsetParent && chips.scrollHeight > chips.clientHeight + 1) out.push('a phrase of a dozen syllables scrolls');
  // Panels must not run into one another.
  const boxes = [...root.querySelectorAll<HTMLElement>('.side > *')].filter(e => e.offsetParent);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
    const p = a.getBoundingClientRect(), q = b.getBoundingClientRect();
    if (Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1) out.push(`${name(a)} runs into ${name(b)}`);
    if (a.id !== 'songTitle' && a.scrollHeight > a.clientHeight + 2) out.push(`${name(a)}: ${a.scrollHeight - a.clientHeight}px cut off`);
  }));
  return [...new Set(out)];
}

const tmp = mkdtempSync(join(tmpdir(), 'htn-layout-')), mic = wav(join(tmp, 'mic.wav'));
/** On a phone held upright the graphs share the column with the choice. */
const upright = (tag: string) => { const [w, h] = tag.split('x').map(Number); return w! < h!; };
mkdirSync(shots, { recursive: true });
async function run(engine: typeof chromium) {
  const { server, invite } = await startApp(dist, join(tmp, engine.name() + '.db'));
  const browser = await launch(engine, mic);
  const failures: string[] = [], drawn = new Map<string, string>();
  try {
    const device = async (): Promise<Page> => {
      const ctx = await browser.newContext({ hasTouch: true, deviceScaleFactor: 2, locale: 'ru-RU' }); ctx.setDefaultTimeout(20_000);
      return ctx.newPage();
    };
    const me = await device();
    await me.goto(invite); await me.getByText('Сохрани свою личную ссылку').waitFor();
    const personal = await me.locator('input.link').inputValue();
    await me.getByRole('button', { name: 'Петь →' }).click(); await me.locator('#openSettings').click(); await me.locator('#openLibrary').click();
    await me.getByRole('button', { name: 'Вписать ноты руками' }).click();
    await me.locator('textarea').fill(LONG); await me.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await me.locator('.name', { hasText: 'Очень длинное' }).waitFor();
    await me.waitForTimeout(500);
    await Promise.all(Array.from({ length: LANES }, async (_, lane) => { const p = await device(); await p.goto(personal); await visit(p, SIZES.filter((_, i) => i % LANES === lane)); }));
  } finally { await browser.close(); server.kill(); }
  for (const [tag, what] of [...drawn].sort()) console.log(`${engine.name()} ${tag}: ${what}`);
  assert.deepEqual(failures, [], engine.name());
  console.log(`${engine.name()}: ${look ? 'pictures taken' : 'the singing screen fits every size'}`);

  async function visit(me: Page, sizes: (readonly [number, number])[]) {
    await me.locator('.item', { hasText: 'Очень длинное' }).getByRole('button', { name: 'Петь' }).click(); await me.locator('#toast').waitFor({ state: 'hidden' });
    const check = async (tag: string, picture = true) => {
      await me.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (picture) await me.screenshot({ path: join(shots, `${engine.name()}-${tag}.png`) });
      if (!look) failures.push(...(await me.evaluate(wrong)).map(w => `${tag}: ${w}`));
    };
    for (const [width, height] of sizes) {
      const tag = `${width}x${height}`;
      await me.setViewportSize({ width, height });
      for (const scene of ['note', 'song', 'long'] as const) {
        await me.locator(scene === 'note' ? '#modeNote' : '#modeSong').click();
        if (scene !== 'note') await me.locator('#song').selectOption(scene === 'song' ? { label: 'Ёлочка-ёлка, лесной аромат (альт)' } : { index: 1 });
        if (scene === 'long') await me.locator('#phrase').selectOption('0');
        await check(`${tag}-${scene}`);
        if (scene === 'long' && !look) { // every syllable in its turn, then the message at the end
          for (let k = 1; k <= 12; k++) { await me.locator('#skipNote').dispatchEvent('click'); await check(`${tag}-${scene}-${k}`, k === 12); }
          await me.locator('#phrase').selectOption('1'); // forty notes: the syllables may scroll, the current one stays in sight
          for (const k of [9, 24, 39, 17, 0]) { await me.locator('.chip').nth(k).dispatchEvent('click'); await check(`${tag}-forty-${k}`, k === 24); }
          await me.locator('#phrase').selectOption('0');
        }
        if (scene === 'song') { await me.locator('#playSong').click(); await me.getByText('■ Песня').waitFor(); await me.locator('#start.recording').waitFor(); await check(`${tag}-playing`); }
        else await me.locator('#start').click();
        await me.locator('#start.recording').waitFor();
        await me.waitForTimeout(scene === 'song' ? 2000 : 500);
        await check(`${tag}-${scene}-recording`);
        await me.locator('#start').click();
      }
      if (look) continue;
      // Folded: only the line is left, the phrase buttons work, the graphs and syllables get the height; it is remembered.
      const share = () => me.evaluate(() => ['graph', 'chips'].map(id => document.getElementById(id)!.getBoundingClientRect().height).reduce((a, b) => a + b)), full = await share();
      await me.locator('#songTitle').click(); await me.locator('#song').waitFor({ state: 'hidden' });
      await check(`${tag}-folded`);
      if (await share() < full || (upright(tag) && await share() < full + 10)) failures.push(`${tag}: folding gave ${await share() - full}px`);
      await me.locator('#nextPhrase').click(); await me.getByText('фраза 2 из 2').waitFor(); await me.locator('#prevPhrase').click(); await me.getByText('фраза 1 из 2').waitFor();
      await me.locator('#modeNote').click(); await me.getByText('Нота: Ля малой (A3)').waitFor(); await check(`${tag}-folded-note`);
      if (await me.evaluate(() => localStorage.getItem('sustain-folded')) !== '1') failures.push(`${tag}: folding is not remembered`);
      await me.locator('#songTitle').click(); await me.locator('#note').waitFor(); await me.locator('#modeSong').click();
      // Settings lie over the screen, leave the sample button free and move nothing.
      const place = () => me.locator('#graph').evaluate(e => JSON.stringify(e.getBoundingClientRect())), before = await place();
      await me.locator('#openSettings').click(); await me.locator('#sound').waitFor();
      await me.screenshot({ path: join(shots, `${engine.name()}-${tag}-settings.png`) });
      const sheet = (await me.locator('#settings').boundingBox())!;
      if (sheet.x < 0 || sheet.y < 0 || sheet.x + sheet.width > width || sheet.y + sheet.height > height) failures.push(`${tag}: settings are outside the screen`);
      if (await place() !== before) failures.push(`${tag}: settings moved the screen`);
      failures.push(...(await me.evaluate(() => {
        const sheet = document.getElementById('settings')!, r = sheet.getBoundingClientRect(), out: string[] = [];
        if (sheet.scrollHeight > sheet.clientHeight || sheet.scrollWidth > sheet.clientWidth) out.push(`cut off: ${sheet.scrollWidth}x${sheet.scrollHeight} in ${sheet.clientWidth}x${sheet.clientHeight}`);
        for (const id of ['mic', 'sound', 'shift', 'pace', 'exactOct', 'tol', 'openLibrary', 'openPeople', 'closeSettings']) {
          const e = document.getElementById(id)!, b = (e.closest('label') ?? e).getBoundingClientRect();
          if (!b.width || b.left < r.left || b.right > r.right || b.top < r.top || b.bottom > r.bottom) out.push(`${id} is outside`);
          if (b.height < 40 || e.matches('[type=range], button, select') && e.getBoundingClientRect().height < 40) out.push(`${id} is too low for a finger`);
        }
        const steps = document.getElementById('pace')!.getBoundingClientRect().width / 26; if (steps < 9) out.push(`a step of the length is ${steps}px`);
        return out;
      })).map(w => `${tag}: settings: ${w}`));
      await me.locator('#play').click(); await me.locator('#sound').selectOption('tone');
      await me.keyboard.press('Escape'); await me.locator('#sound').waitFor({ state: 'hidden' });
      await me.locator('#openSettings').click(); await me.locator('#closeSettings').click(); await me.locator('#sound').waitFor({ state: 'hidden' });
      drawn.set(tag, await me.evaluate(() => ['graph', 'overview'].map(id => { const e = document.getElementById(id) as HTMLCanvasElement, r = e.getBoundingClientRect(); return `${id} ${Math.round(r.width)}x${Math.round(r.height)}`; }).join(', ')));
    }
  }
}
const results = await Promise.allSettled(engines.map(run));
rmSync(tmp, { recursive: true, force: true });
for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
