// One breath over the same note: every syllable takes its own full time, no silence is needed between them.
// The voice is made in the page, so that it can be held for as long as a check needs. Takes real time.
//   node e2e/legato.ts [chromium|webkit] [--part NAME] [--dist DIR]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { voice } from './mic.ts';
import { enter, startApp } from './start.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const after = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1]! : '';
const tmp = mkdtempSync(join(tmpdir(), 'htn-legato-'));
const SONG = 'Название: Проба\n\n[Куплет]\nра-ду-ет нас\nC4 C4 C4 F4\n\nра-ду-ет\nF4 F4 C4\n\nра-ду-ет нас\nC4:6 C4 C4:2 F4\n\nра-ду-ет нас\nC4:0.25 C4:0.25 C4:0.25 F4\n\nра-ду-ет\nC4:4 C4 F4\n';

/** __sing takes [note or 0 for silence, seconds]; the last one goes on. __log keeps every change of the syllables. */
function singer() {
  const w = window as any;
  navigator.mediaDevices.getUserMedia = async () => {
    const c = new AudioContext(), to = c.createMediaStreamDestination(), o = c.createOscillator(), level = c.createGain();
    await c.resume();
    o.type = 'triangle'; level.gain.value = 0; o.connect(level); level.connect(to); o.start();
    for (const [hz, cents] of [[5.5, 6], [0.9, 5]] as const) { const sway = c.createOscillator(), depth = c.createGain(); sway.frequency.value = hz; depth.gain.value = cents; sway.connect(depth); depth.connect(o.detune); sway.start(); } // alive, never out of the corridor
    w.__sing = (notes: [number, number][]) => {
      let at = c.currentTime + 0.02;
      for (const [midi, len] of notes) {
        if (midi) o.frequency.setTargetAtTime(440 * 2 ** ((midi - 69) / 12), at, 0.004);
        level.gain.setTargetAtTime(midi ? 0.3 : 0, at, 0.004); at += len;
      }
      w.__log = [];
    };
    return to.stream;
  };
  addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
    const now = [document.querySelector<HTMLSelectElement>('#phrase')!.value, ...[...document.querySelectorAll('.chip')].map(e => e.className.slice(5) || '-')].join(' ');
    if (w.__log && w.__log.at(-1)?.[0] !== now) w.__log.push([now, performance.now() / 1000]);
  }).observe(document.getElementById('chips')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }));
}

type Stage = { p: Page; pick(phrase: number): Promise<void>; record(): Promise<void>; sing(...notes: [number, number][]): Promise<number>; /** when the syllables became such, s */ at(state: string): Promise<number>; state(): Promise<string>; number(id: string): Promise<number> };
const between = (x: number, low: number, high: number, what: string) => assert.ok(x >= low && x <= high, `${what}: ${x.toFixed(2)} s, not ${low}..${high}`);
const CASES: Record<string, (s: Stage) => Promise<void>> = {
  async 'one breath'({ p, pick, record, sing, at, state, number }) {
    await pick(0); await record();
    const began = await sing([60, 0]), one = await at('0 done now - -'), two = await at('0 done done now -'), three = await at('0 done done done now');
    between(one - began, 0.5, 0.8, 'the first'); between(two - one, 0.49, 0.65, 'the second'); between(three - two, 0.49, 0.65, 'the third');
    await p.waitForTimeout(1000);
    assert.equal(await state(), '0 done done done now', 'another note is not passed'); assert.equal(await p.locator('#scaleNote').textContent(), 'До', 'drawn out before another note: measured by its own pitch');
    assert.ok(await number('#hold') > 2.3, 'held all the time'); assert.ok(await number('#rIn') >= 96);
    // The next phrase begins with the last note of this one, still held.
    await sing([65, 0]); const over = await at('0 done done done done'), next = await at('1 now - -'), four = await at('1 done now -'), five = await at('1 done done now');
    between(next - over, 1.7, 2.2, 'the pause between the phrases'); between(four - next, 0.49, 0.65, 'after the phrase has appeared'); between(five - four, 0.49, 0.65, 'its second');
    await p.waitForTimeout(700); assert.equal(await state(), '1 done done now'); assert.ok(await number('#rBest') > 3.4, 'one stretch over both phrases');
  },
  async 'the shortest time'({ p, pick, record, sing, at, state }) {
    await p.locator('#pace').evaluate((e: HTMLInputElement) => { e.value = '50'; e.dispatchEvent(new Event('input')); });
    await pick(3); await record(); // a quarter of a beat is 0.08 s, but a tenth of a second is the least that counts
    await sing([60, 0.04], [0, 0.3], [60, 0.05], [0, 0.3], [60, 0.04], [0, 0]); await p.waitForTimeout(1100); assert.equal(await state(), '3 now - - -', 'a blip is not a note');
    await sing([60, 0]); const one = await at('3 done now - -'), three = await at('3 done done done now'); between(three - one, 0.18, 0.3, 'one breath over two more syllables');
    await p.waitForTimeout(500); assert.equal(await state(), '3 done done done now', 'another note is not passed');
  },
  async 'the longest time'({ p, pick, record, sing, at, state }) {
    await p.locator('#pace').evaluate((e: HTMLInputElement) => { e.value = '300'; e.dispatchEvent(new Event('input')); });
    await pick(4); await record(); // four beats of 1.9 s: 6 s to hold, then 1.5 s
    await sing([60, 5.7], [0, 0.3], [60, 0]); await p.waitForTimeout(11_000); assert.equal(await state(), '4 now - -', 'less than six seconds');
    const one = await at('4 done now -'), two = await at('4 done done now'); between(two - one, 1.48, 1.7, 'the second');
  },
  async 'only full time counts'({ p, pick, record, sing, state }) {
    await pick(0); await record();
    await sing([60, 0.33], [0, 0.25], [60, 0.33], [0, 0.25], [60, 0.33], [0, 0.25], [60, 0.33], [0, 0]); await p.waitForTimeout(2600);
    assert.equal(await state(), '0 now - - -', 'pieces are not added up');
    await sing([60, 1.22], [0, 0]); await p.waitForTimeout(1700);
    assert.equal(await state(), '0 done done now -', 'two full times and a piece');
    await sing([60, 0.4], [0, 0]); await p.waitForTimeout(900); assert.equal(await state(), '0 done done now -', 'the piece is lost in the silence');
  },
  async 'taken anew'({ pick, record, sing, at }) {
    await pick(0); await record();
    await sing([60, 0.8], [0, 0.2], [60, 0.8], [0, 0.2], [60, 0.8], [0, 0.2], [65, 0.8], [0, 0]);
    const times = [await at('0 done now - -'), await at('0 done done now -'), await at('0 done done done now'), await at('0 done done done done')];
    for (let k = 1; k < 4; k++) between(times[k]! - times[k - 1]!, 0.85, 1.2, 'syllable ' + (k + 1));
  },
  async 'a tap on a syllable'({ p, pick, record, sing, at }) {
    await pick(0); await record(); await sing([60, 0]); await at('0 done now - -'); await p.waitForTimeout(250);
    await p.locator('.chip').nth(2).click();
    between(await at('0 done skip done now') - await at('0 done skip now -'), 0.49, 0.65, 'from the tap');
  },
  async 'the sample leads'({ p, pick, record, sing, at }) {
    await pick(2); await record(); await sing([60, 0]); await p.locator('#restartPhrase').click(); await p.locator('#playPhrase').click(); // C4 for 3.8 s, 0.7, 1.3, then F4; 3 s, 0.5 and 1 to hold
    const one = await at('2 done now - -'), two = await at('2 done done now -'), three = await at('2 done done done now');
    between(two - one, 1.15, 1.6, 'the second waits for the sample'); between(three - two, 1.05, 1.45, 'the third too');
  },
  async 'the sample is cut'({ p, pick, record, sing, at }) {
    await pick(2); await record(); await sing([60, 0]); await p.locator('#restartPhrase').click(); await p.locator('#playPhrase').click();
    const one = await at('2 done now - -'); await p.locator('#play').click();
    between(await at('2 done done now -') - one, 0.5, 1.1, 'nothing to wait for');
  },
};
try {
  const only = after('--part'), dist = after('--dist') || 'dist', queue = engines.flatMap(engine => Object.entries(CASES).filter(([n]) => n.includes(only)).map(([name, run]) => ({ engine, name, run }))), bad: string[] = [];
  const silent = voice(join(tmp, 'silent.wav'), [], 1);
  let n = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (let job; (job = queue.shift());) {
      const { engine, name, run } = job, { server, origin, invite } = await startApp(dist, join(tmp, n++ + '.db')), browser = await launch(engine, silent);
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } }); p.setDefaultTimeout(10_000);
        await p.context().addInitScript(...await enter(origin, invite)); await p.context().addInitScript(singer);
        await p.context().addInitScript(() => { try { for (const [k, v] of Object.entries({ 'sustain-pace': '100', 'sustain-tol': '20', 'sustain-exact': '1' })) localStorage.setItem(k, v); } catch { /* about:blank */ } });
        await p.goto(origin);
        const press = (text: string) => p.getByRole('button', { name: text, exact: true }).first().click();
        await press('Настройки'); await press('Мои песни'); await press('Вписать ноты руками'); await p.locator('textarea').fill(SONG); await press('Сохранить');
        await p.locator('.item', { hasText: 'Проба' }).getByRole('button', { name: 'Петь' }).click(); await p.locator('.chip').first().waitFor();
        const state = () => p.evaluate(() => [document.querySelector<HTMLSelectElement>('#phrase')!.value, ...[...document.querySelectorAll('.chip')].map(e => e.className.slice(5) || '-')].join(' '));
        await run({
          p, state,
          pick: async k => { await p.locator('#phrase').selectOption(String(k)); },
          record: async () => { await p.locator('#start').click(); await p.locator('#start.recording').waitFor(); await p.waitForTimeout(300); },
          sing: (...notes) => p.evaluate(x => { (window as any).__sing(x); return performance.now() / 1000; }, notes),
          number: async id => parseFloat((await p.locator(id).textContent())!.replace(',', '.')),
          at: async want => {
            const h = await p.waitForFunction(s => (window as any).__log.find((x: [string, number]) => x[0] === s)?.[1], want, { timeout: 6000 }).catch(async () => assert.fail(`no "${want}", stuck at "${await state()}"`));
            return await h.jsonValue() as number;
          },
        });
        console.log(`${engine.name()}: ${name}`);
      } catch (e) { bad.push(`${engine.name()}: ${name}: ${(e as Error).message.replace(/\s+/g, ' ')}`); }
      finally { await browser.close(); server.kill(); }
    }
  }));
  for (const b of bad) console.error('FAILED ' + b);
  if (bad.length) process.exitCode = 1;
} finally { rmSync(tmp, { recursive: true, force: true }); }
