// "▶ Песня": the sample of the whole song without a stop, the screen going after it. What the page hands to the
// browser is written down with its exact times, so the pace is checked to a millisecond. Takes real time.
//   node e2e/song.ts [chromium|webkit] [--part NAME] [--dist DIR]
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
const tmp = mkdtempSync(join(tmpdir(), 'htn-song-'));
const SHORT = 'Название: Проба\n\n[Куплет]\nраз два три\nC4 D4 E4\n\nраз два\nE4 F4:2\n\n[Припев]\nраз два три\nG4 C4 C4\n';
/** Three hundred notes in half a minute, and as many in more than five minutes. */
const many = (title: string, beats: string) => `Название: ${title}\n\n[Песня]\n${Array(20).fill(Array.from({ length: 15 }, (_, k) => 'CDEFG'[k % 5] + '4' + beats).join(' ')).join('\n\n')}\n`;

/** __notes: every note given to the browser; __log: every change of the screen, s of the page's clock; __sing: see legato.ts. */
function spy() {
  const w = window as any; w.__notes = []; w.__log = [];
  type Note = { ctx: BaseAudioContext; pitch: number; at: number; end: number; cut: boolean };
  const notes = new WeakMap<AudioScheduledSourceNode, Note>();
  for (const kind of [OscillatorNode, AudioBufferSourceNode]) {
    const start = kind.prototype.start as any, stop = kind.prototype.stop as any;
    kind.prototype.start = function (this: any, at = 0, ...rest: any[]) {
      const n: Note = { ctx: this.context, pitch: this instanceof OscillatorNode ? this.frequency.value : (rest[0] ?? 0) * 100 + this.playbackRate.value, at, end: Infinity, cut: false };
      notes.set(this, n); w.__notes.push(n); return start.call(this, at, ...rest);
    } as any;
    kind.prototype.stop = function (this: any, at = 0) { const n = notes.get(this)!; n.cut = n.end < Infinity; n.end = at; return stop.call(this, at); } as any;
  }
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
    };
    return to.stream;
  };
  addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
    const now = w.__state();
    if (w.__log.at(-1)?.[0] !== now) w.__log.push([now, performance.now() / 1000]);
  }).observe(document.getElementById('chips')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }));
  w.__state = () => [document.querySelector<HTMLSelectElement>('#phrase')!.value, ...[...document.querySelectorAll('.chip')].map(e => e.className.slice(5) || '-')].join(' ');
}

type Note = { pitch: number; at: number; end: number; cut: boolean };
type Stage = { p: Page; /** a song of the library */ song(title: string): Promise<void>; press(id: string): Promise<void>; state(): Promise<string>; log(): Promise<[string, number][]>; /** forgets what was, then gives what the page has started since, by its own clock */ clear(): Promise<void>; notes(): Promise<Note[]>; button(): Promise<string>; loud(): Promise<number>; reach(phrase: number): Promise<void>; record(): Promise<void>; sing(...notes: [number, number][]): Promise<void> };
const near = (x: number, want: number, within: number, what: string) => assert.ok(Math.abs(x - want) <= within, `${what}: ${x.toFixed(3)}, not ${want.toFixed(3)}`);
/** Every note begins 0.05 s after the one before it, and one beat later still where a phrase begins (`edges`: its first notes). */
const paced = (all: Note[], lens: number[], edges: number[], beat: number) => all.slice(1).forEach((n, i) => near(n.at - all[i]!.at, lens[i]! + (edges.includes(i + 1) ? beat : 0) + 0.05, 0.002, `from note ${i + 1} to the next`));
const DEFAULT = { need: '0.3', sound: 'tone' };
type Case = { set?: Partial<typeof DEFAULT>; run(s: Stage): Promise<void> };
const CASES: Record<string, Case> = {};
for (const sound of ['tone', 'piano']) CASES[`as the phrases, ${sound}`] = { set: { need: '0.5', sound }, async run({ p, song, press, clear, notes, log, button, state }) {
  await song('Проба'); await p.locator('#shift').evaluate((e: HTMLSelectElement) => { e.value = '-2'; e.dispatchEvent(new Event('change')); });
  const apart: Note[] = [], length = (n: Note) => n.end - n.at;
  for (const k of ['0', '1', '2']) { await p.locator('#phrase').selectOption(k); await clear(); await press('playPhrase'); await p.waitForTimeout(300); apart.push(...await notes()); }
  await clear(); await press('playSong'); assert.equal(await button(), '■ Песня');
  assert.equal(await state(), '0 now - -', 'from the first phrase');
  await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 12_000 });
  const all = await notes(), lens = [1, 1, 1, 1, 2, 1, 1, 1].map(b => b * 0.625);
  assert.deepEqual(all.map(n => n.pitch), apart.map(n => n.pitch), 'the same notes in the same key and sound');
  all.forEach((n, i) => { near(length(n), length(apart[i]!), 0.002, `length of note ${i + 1}`); assert.ok(!n.cut, `note ${i + 1} was cut`); });
  paced(all, lens, [3, 5], 0.625);
  // Only listening: what has sounded is neither sung nor missed.
  const seen = (await log()).slice(-8);
  assert.deepEqual(seen.map(x => x[0]), ['0 now - -', '0 - now -', '0 - - now', '1 now -', '1 - now', '2 now - -', '2 - now -', '2 - - now']);
  seen.slice(1).forEach(([what, t], i) => near(t, all[i + 1]!.at, 0.15, `the screen comes to "${what}"`));
  near(await p.evaluate(() => performance.now() / 1000), all[7]!.end, 0.4, 'the button turns back when the song is over');
  assert.equal(await state(), '2 - - now', 'the last phrase stays');
} };
/** What stops the song, and where the screen is afterwards; `sounds`: it plays something itself. */
type Stop = { act(s: Stage): Promise<void>; at: string; sounds?: number };
const change = (id: string, value: string) => ({ p }: Stage) => p.locator(id).evaluate((e: HTMLSelectElement, v) => { e.value = v; e.dispatchEvent(new Event('change')); }, value);
const tap = (id: string) => ({ press }: Stage) => press(id);
const hide = ({ p }: Stage) => p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
const STOPS: Record<string, Stop> = {
  'the same button': { act: tap('playSong'), at: '1 now -' },
  'the note': { act: tap('play'), at: '1 now -', sounds: 1 },
  'the phrase': { act: tap('playPhrase'), at: '1 now -', sounds: 2 },
  'another song': { act: change('#song', 'elochka'), at: '' },
  'a phrase from the list': { act: change('#phrase', '2'), at: '2 now - -' },
  'the previous phrase': { act: tap('prevPhrase'), at: '0 now - -' },
  'the next phrase': { act: tap('nextPhrase'), at: '2 now - -' },
  'the phrase anew': { act: tap('restartPhrase'), at: '1 now -' },
  'a syllable': { act: ({ p }) => p.locator('.chip').nth(1).click(), at: '1 skip now' },
  'another mode': { act: tap('modeNote'), at: '1 now -' },
  'another key': { act: change('#shift', '-1'), at: '1 now -' },
  'another sound': { act: change('#sound', 'piano'), at: '1 now -' },
  'leaving the page': { act: tap('openLibrary'), at: '1 now -' },
  'a hidden page': { act: hide, at: '1 now -' },
};
for (let part = 0; part < 3; part++) CASES[`stops ${part + 1}`] = { async run(s) {
  const { p, song, press, clear, notes, reach, state, button, loud } = s;
  for (const [what, { act, at, sounds = 0 }] of Object.entries(STOPS).filter((_, i) => i % 3 === part)) {
    await p.evaluate(() => { delete (document as any).hidden; });
    await song('Проба'); await press('playSong'); await reach(1); assert.ok(await loud() > 0.01, `${what}: the song sounds`);
    await clear(); await act(s); await p.waitForTimeout(200);
    assert.equal(await button(), '▶ Песня', what); if (!sounds) assert.ok(await loud() < 0.002, `${what}: still sounds`);
    await p.waitForTimeout(1300);
    assert.equal((await notes()).length, sounds, `${what}: notes started afterwards`);
    if (at) assert.equal(await state(), at, what); else assert.match(await state(), /^\d now/, what);
    if (!sounds) assert.ok(await loud() < 0.002, `${what}: sounds again`);
  }
} };
// C4 D4 E4 | E4 F4:2 | G4 C4 C4, a beat of 1.25 s. The voice is late for nothing and passes the same note in one breath.
const BEAT = 1.25, sung = (notes: [number, number][]): [number, number][] => notes.map(([m, beats]) => [m, BEAT * beats + 0.05]);
CASES['singing along'] = { set: { need: '1' }, async run({ p, song, press, record, sing, clear, notes, log, state, button }) {
  await song('Проба'); await record(); await clear(); await press('playSong');
  await sing(...sung([[60, 1], [62, 1], [64, 1]]), [64, BEAT], ...sung([[64, 1], [0, 2]]), [0, BEAT], ...sung([[67, 1], [60, 1], [60, 1]]), [0, 0]); // through the first pause, silent on the long F4
  await p.waitForFunction(() => /Фраза спета/.test(document.getElementById('songMsg')!.textContent!), undefined, { timeout: 19_000 }).catch(async () => assert.fail('stuck at ' + await state()));
  assert.match((await p.locator('#songMsg').textContent())!, /3 из 3 .*Это конец/);
  const seen = await log(), all = await notes(), when = (s: string) => seen.find(x => x[0] === s)?.[1] ?? assert.fail(`no "${s}" in ${seen.map(x => x[0]).join(' | ')}`);
  paced(all, [1, 1, 1, 1, 2, 1, 1, 1].map(b => b * BEAT), [3, 5], BEAT);
  when('0 done done done');
  near(when('1 now -'), all[3]!.at, 0.15, 'the second phrase opens in its moment');
  near(when('1 done now'), all[3]!.at + 1.1, 0.25, 'the same note over the edge of a phrase takes its own full time');
  near(when('2 now - -'), all[5]!.at, 0.15, 'a missed note does not hold the song'); assert.ok(!seen.some(x => x[0] === '1 done done'));
  assert.ok(when('2 done done done') >= all[7]!.at + 0.97, 'the same note again waits for the sample');
  assert.equal(await state(), '2 done done done');
  await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 3000 });
  assert.equal(await p.locator('#start').textContent(), 'Стоп', 'the recording goes on');
  await press('playSong'); await p.waitForTimeout(500); await press('start'); assert.equal(await button(), '▶ Песня', '"Стоп" stops the song too');
} };
CASES['joining in the middle'] = { set: { need: '1' }, async run({ p, song, press, record, sing, clear, notes, reach, state, button, log }) {
  await song('Проба'); await clear(); await press('playSong'); await reach(1); await record();
  assert.equal(await state(), '1 now -', 'the place is kept'); assert.equal(await button(), '■ Песня');
  await sing([64, 0.2], [65, 0]); await p.locator('.chip.done').waitFor({ timeout: 5000 }); await reach(2);
  assert.ok((await log()).some(x => x[0] === '1 skip done'), 'the voice counts'); assert.ok((await notes()).every(n => !n.cut));
  near((await log()).find(x => x[0] === '2 now - -')![1], (await notes())[5]!.at, 0.15, 'the third phrase');
} };
CASES['three hundred notes'] = { async run({ p, song, press, clear, notes, state }) {
  await song('Быстрая'); await clear(); await press('playSong'); await p.waitForTimeout(500);
  const first = (await notes()).length; assert.ok(first < 120, `${first} notes at once`);
  await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 40_000 });
  const all = await notes(); assert.equal(all.length, 300); assert.ok(all.every(n => !n.cut));
  paced(all, Array(300).fill(0.375 * 0.125), Array.from({ length: 19 }, (_, k) => 15 * (k + 1)), 0.375);
  assert.equal(await state(), `19 ${'- '.repeat(14)}now`);
} };
CASES['five minutes, in silence'] = { set: { need: '0.5' }, async run({ p, song, press, clear, record, notes, state, button }) {
  await song('Длинная'); await clear(); await record(); await press('playSong');
  await p.waitForTimeout(1000); assert.ok((await notes()).length <= 18, 'only the nearest notes');
  await p.waitForTimeout(33_500);
  assert.equal(await p.locator('#start').textContent(), 'Стоп', 'the recording goes on while the song sounds'); assert.equal(await button(), '■ Песня');
  const k = await p.evaluate(() => { const c = (window as any).__tap.context as AudioContext; return (window as any).__notes.filter((n: any) => n.ctx === c && n.at <= c.currentTime).length - 1; });
  assert.ok(k > 45); assert.equal((await state()).split(' ')[0], String(Math.floor(k / 15)), 'the screen follows a silent singer');
  assert.ok((await notes()).length < k + 20); await press('playSong'); assert.equal(await p.locator('#start').textContent(), 'Стоп');
} };

try {
  const only = after('--part'), dist = after('--dist') || 'dist', bad: string[] = [];
  const queue = engines.flatMap(engine => Object.entries(CASES).filter(([n]) => n.includes(only)).map(([name, c]) => ({ engine, name, c }))).sort((a, b) => Number(/five|three/.test(b.name)) - Number(/five|three/.test(a.name)));
  const silent = voice(join(tmp, 'silent.wav'), [], 1);
  let n = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job; (job = queue.shift());) {
      const { engine, name, c } = job, { server, origin, invite } = await startApp(dist, join(tmp, n++ + '.db')), browser = await launch(engine, silent);
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } }); p.setDefaultTimeout(10_000);
        const { need, sound } = { ...DEFAULT, ...c.set };
        await p.context().addInitScript(...await enter(origin, invite)); await p.context().addInitScript(spy);
        await p.context().addInitScript(set => { try { for (const [k, v] of Object.entries(set)) localStorage.setItem(k, v); } catch { /* about:blank */ } }, { 'sustain-need': need, 'sustain-sound': sound, 'sustain-tol': '20', 'sustain-exact': '1' });
        const loaded = sound === 'tone' ? null : p.waitForResponse(r => r.url().endsWith(`/sounds/${sound}.mp3`));
        await p.goto(origin); await loaded; if (loaded) await p.waitForTimeout(1500);
        const click = (text: string) => p.getByRole('button', { name: text, exact: true }).first().click();
        await click('Мои песни');
        for (const text of [SHORT, many('Быстрая', ':0.125'), many('Длинная', '')]) { await click('Вписать ноты руками'); await p.locator('textarea').fill(text); await click('Сохранить'); await p.locator('.name', { hasText: /: (.*)/.exec(text)![1]! }).waitFor(); }
        const stage: Stage = {
          p, press: id => p.locator('#' + id).click(),
          song: async title => {
            if (!await p.locator('#view').isVisible()) await click('Мои песни');
            await p.locator('.item', { hasText: title }).getByRole('button', { name: 'Петь' }).click(); await p.locator('.chip').first().waitFor();
            await p.locator('#phrase').selectOption('2'); // the song begins with the first phrase wherever the singer is
          },
          state: () => p.evaluate(() => (window as any).__state()), log: () => p.evaluate(() => (window as any).__log),
          clear: () => p.evaluate(() => { (window as any).__notes.length = (window as any).__log.length = 0; }),
          notes: () => p.evaluate(() => {
            const w = window as any, c = w.__tap?.context as AudioContext; if (!c) return [];
            const shift = performance.now() / 1000 - c.currentTime;
            return w.__notes.filter((n: any) => n.ctx === c).map((n: any) => ({ pitch: n.pitch, at: n.at + shift, end: n.end + shift, cut: n.cut }));
          }),
          button: async () => (await p.locator('#playSong').textContent())!,
          loud: () => p.evaluate(() => { const b = new Float32Array(2048); (window as any).__tap.getFloatTimeDomainData(b); return Math.max(...b.map(Math.abs)); }),
          reach: async k => { await p.waitForFunction(k => (document.querySelector('#phrase') as HTMLSelectElement).value === String(k), k, { timeout: 8000 }); await p.waitForTimeout(150); },
          record: async () => { await p.locator('#start').click(); await p.locator('#start.recording').waitFor(); },
          sing: (...notes) => p.evaluate(x => (window as any).__sing(x), notes),
        };
        await c.run(stage);
        console.log(`${engine.name()}: ${name}`);
      } catch (e) { bad.push(`${engine.name()}: ${name}: ${(e as Error).message.replace(/\s+/g, ' ').slice(0, 400)}`); }
      finally { await browser.close(); server.kill(); }
    }
  }));
  for (const b of bad) console.error('FAILED ' + b);
  if (bad.length) process.exitCode = 1;
} finally { rmSync(tmp, { recursive: true, force: true }); }
