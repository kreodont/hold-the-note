// "▶ Песня": the sample of the whole song without a stop, the screen going after it; it and "▶ Фраза" turn the
// recording on, and play on without a microphone. What the page hands to the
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
const SLOW = 'Название: Тягучая\nТемп: 40\n\n[Песня]\nраз два\nC6:16 C4\n\nраз два\nC4 C4\n\nраз два\nC4 C4\n';
const QUARTERS = 'Название: Дробная\n\n[Песня]\n' + Array(3).fill('C4:0.25 D4:0.25 E4:0.25 F4:0.25').join('\n\n') + '\n';
const RHYTHM = 'Название: Ритм\nТемп: 120\n\n[Песня]\nC4 D4:0.5 E4:1.5 F4:2\n\nC4 D4:0.5 E4:1.5 F4:2\n\nC4 D4\n';
const SHORT = 'Название: Проба\n\n[Куплет]\nраз два три\nC4 D4 E4\n\nраз два\nE4 F4:2\n\n[Припев]\nраз два три\nG4 C4 C4\n';
/** Three hundred notes in half a minute, and as many in more than five minutes. */
const many = (title: string, beats: string) => `Название: ${title}\n\n[Песня]\n${Array(20).fill(Array.from({ length: 15 }, (_, k) => 'CDEFG'[k % 5] + '4' + beats).join(' ')).join('\n\n')}\n`;

/** What the browser does when asked for the microphone; `late`: waits for the test to call __answer. */
type Mic = 'given' | 'late' | 'refused' | 'none';
/** __notes: every note given to the browser; __log: every change of the screen, s of the page's clock; __sing: see legato.ts; __asked: how many times for the microphone. */
function spy(mic: Mic) {
  const w = window as any; w.__notes = []; w.__log = []; w.__asked = 0; w.__mic = mic;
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
  navigator.mediaDevices.getUserMedia = mic === 'none' ? undefined as any : async () => {
    w.__asked++;
    if (w.__mic === 'refused' || w.__mic === 'late' && !await new Promise(answer => { w.__answer = answer; })) throw new DOMException('Permission denied', 'NotAllowedError');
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
    return w.__stream = to.stream;
  };
  addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
    const now = w.__state();
    if (w.__log.at(-1)?.[0] !== now) w.__log.push([now, performance.now() / 1000]);
  }).observe(document.getElementById('chips')!, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }));
  w.__state = () => [document.querySelector<HTMLSelectElement>('#phrase')!.value, ...[...document.querySelectorAll('.chip')].map(e => e.className.slice(5) || '-')].join(' ');
}

type Note = { pitch: number; at: number; end: number; cut: boolean };
type Stage = { p: Page; /** a song of the library */ song(title: string): Promise<void>; press(id: string): Promise<void>; state(): Promise<string>; log(): Promise<[string, number][]>; /** forgets what was, then gives what the page has started since, by its own clock */ clear(): Promise<void>; notes(): Promise<Note[]>; button(): Promise<string>; loud(): Promise<number>; reach(phrase: number): Promise<void>; record(): Promise<void>; sing(...notes: [number, number][]): Promise<void>; /** the browser's own question is answered */ answer(yes: boolean): Promise<void>; asked(): Promise<number>; /** the recording: the button, whether the microphone is on, s drawn on the graph */ recorded(): Promise<{ button: string; on: boolean; long: number }>; message(): Promise<string>; dialogs: string[] };
const near = (x: number, want: number, within: number, what: string) => assert.ok(Math.abs(x - want) <= within, `${what}: ${x.toFixed(3)}, not ${want.toFixed(3)}`);
/** Every note begins 0.05 s after the one before it, and one beat but at least half a second later still where a phrase begins (`edges`: its first notes). */
const paced = (all: Note[], lens: number[], edges: number[], beat: number) => all.slice(1).forEach((n, i) => near(n.at - all[i]!.at, lens[i]! + (edges.includes(i + 1) ? Math.max(0.5, beat) : 0) + 0.05, 0.002, `from note ${i + 1} to the next`));
const DEFAULT = { pace: '60', sound: 'tone' };
type Case = { set?: Partial<typeof DEFAULT>; mic?: Mic; run(s: Stage): Promise<void> };
const CASES: Record<string, Case> = {};
for (const [sound, mic, was] of [['tone', 'given', 'skip'], ['piano', 'refused', '-']] as const) CASES[`as the phrases, ${sound}, microphone ${mic}`] = { set: { pace: '100', sound }, mic, async run({ p, song, press, clear, notes, log, button, state }) {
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
  // Recorded in silence, the notes are missed; without a microphone they are only listened to, neither sung nor missed.
  const seen = (await log()).slice(-8);
  assert.deepEqual(seen.map(x => x[0]), ['0 now - -', `0 ${was} now -`, `0 ${was} ${was} now`, '1 now -', `1 ${was} now`, '2 now - -', `2 ${was} now -`, `2 ${was} ${was} now`]);
  seen.slice(1).forEach(([what, t], i) => near(t, all[i + 1]!.at, 0.15, `the screen comes to "${what}"`));
  near(await p.evaluate(() => performance.now() / 1000), all[7]!.end, 0.4, 'the button turns back when the song is over');
  assert.equal(await state(), `2 ${was} ${was} now`, 'the last phrase stays');
} };
/** What stops the song, and where the screen is afterwards; `sounds`: it plays something itself. */
type Stop = { act(s: Stage): Promise<void>; at: string; sounds?: number };
const change = (id: string, value: string) => ({ p }: Stage) => p.locator(id).evaluate((e: HTMLSelectElement, v) => { e.value = v; e.dispatchEvent(new Event('change')); }, value);
const tap = (id: string) => ({ press }: Stage) => press(id);
const hide = ({ p }: Stage) => p.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
const STOPS: Record<string, Stop> = {
  'the same button': { act: tap('playSong'), at: '1 now -' },
  'the note': { act: tap('play'), at: '1 now -', sounds: 1 },
  'the phrase': { act: tap('playPhrase'), at: '1 skip now', sounds: 2 },
  'another song': { act: change('#song', 'elochka'), at: '' },
  'a phrase from the list': { act: change('#phrase', '2'), at: '2 now - -' },
  'the previous phrase': { act: tap('prevPhrase'), at: '0 now - -' },
  'the next phrase': { act: tap('nextPhrase'), at: '2 now - -' },
  'the phrase anew': { act: tap('restartPhrase'), at: '1 now -' },
  'a syllable': { act: ({ p }) => p.locator('.chip').nth(1).click(), at: '1 skip now' },
  'another mode': { act: tap('modeNote'), at: '1 now -' },
  'another key': { act: change('#shift', '-1'), at: '1 now -' },
  'another sound': { act: change('#sound', 'piano'), at: '1 now -' },
  'leaving the page': { act: async ({ press }) => { await press('openSettings'); await press('openLibrary'); }, at: '1 now -' },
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
CASES['singing along'] = { set: { pace: '200' }, async run({ p, song, press, record, sing, clear, notes, log, state, button }) {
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
CASES['joining in the middle'] = { set: { pace: '200' }, mic: 'late', async run({ p, song, press, answer, sing, clear, notes, reach, state, button, log }) {
  await song('Проба'); await clear(); await press('playSong'); await reach(1); await answer(true);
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
  assert.equal(await state(), `19 ${'skip '.repeat(14)}now`);
} };
CASES['five minutes, in silence'] = { set: { pace: '100' }, async run({ p, song, press, clear, notes, state, button }) {
  await song('Длинная'); await clear(); await press('playSong');
  await p.waitForTimeout(1000); assert.ok((await notes()).length <= 18, 'only the nearest notes');
  await p.waitForTimeout(33_500);
  assert.equal(await p.locator('#start').textContent(), 'Стоп', 'the recording goes on while the song sounds'); assert.equal(await button(), '■ Песня');
  const k = await p.evaluate(() => { const c = (window as any).__tap.context as AudioContext; return (window as any).__notes.filter((n: any) => n.ctx === c && n.at <= c.currentTime).length - 1; });
  assert.ok(k > 45); assert.equal((await state()).split(' ')[0], String(Math.floor(k / 15)), 'the screen follows a silent singer');
  assert.ok((await notes()).length < k + 20); await press('playSong'); assert.equal(await p.locator('#start').textContent(), 'Стоп');
} };

// The ends of the slider. A note shorter than the rise and the fall of its sound must still be heard; a piano fades long before the end of a slow one.
for (const sound of ['tone', 'piano', 'choir']) CASES[`shortest notes, ${sound}`] = { set: { pace: '50', sound }, async run({ p, song, press, clear, notes }) {
  await song('Проба'); await p.locator('#phrase').selectOption('0'); await clear(); await press('playPhrase'); await p.waitForTimeout(1300);
  const all = await notes(); assert.equal(all.length, 3); paced(all, [0.3125, 0.3125, 0.3125], [], 0.3125);
  all.forEach(n => assert.ok(n.end - n.at > 0.31 && n.end - n.at < 0.4, `a note of ${n.end - n.at} s`));
  if (sound === 'tone') { // the song at the same pace still leaves half a second to breathe
    await clear(); await press('playSong'); await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 6000 });
    const whole = await notes(); assert.equal(whole.length, 8); near(whole[3]!.at - whole[2]!.at, 0.3125 + 0.05 + 0.5, 0.002, 'the pause between the phrases'); paced(whole, [1, 1, 1, 1, 2, 1, 1, 1].map(b => b * 0.3125), [3, 5], 0.3125);
  }
  // How loud a note of 0.3 s is, and one of a quarter of a beat, 0.08 s; the recording makes them softer.
  await press('start');
  const peak = (text: string, id: string) => p.evaluate(async id => {
    const a = (window as any).__tap as AnalyserNode, b = new Float32Array(2048); let most = 0; document.getElementById(id)!.click();
    for (const until = performance.now() + 900; performance.now() < until; await new Promise(requestAnimationFrame)) { a.getFloatTimeDomainData(b); for (const v of b) most = Math.max(most, Math.abs(v)); }
    return most;
  }, id).then(x => assert.ok(x > 0.02, `${text}: ${x}`));
  await peak('the phrase', 'playPhrase'); await press('start'); await p.waitForTimeout(300); await peak('a short press', 'play');
  await song('Дробная'); await peak('a quarter of a beat', 'playPhrase'); await p.waitForTimeout(300); await peak('the song', 'playSong');
} };
CASES['longest note, piano, not forgotten'] = { set: { pace: '300', sound: 'piano' }, async run({ p, song, press, clear, notes, recorded, button, state }) {
  await song('Тягучая'); await clear(); await press('playSong'); await p.waitForTimeout(3000); // C6 for more than a minute, its recording is over in 4 s
  const [first] = await notes(); near(first!.end - first!.at, 72, 0.15, 'the first note');
  await p.waitForTimeout(34_000); assert.equal((await recorded()).button, 'Стоп', 'the song still plays'); assert.equal(await button(), '■ Песня'); assert.equal(await state(), '0 now -');
} };
CASES['the slider'] = { set: { pace: '60' }, async run({ p }) {
  const at = () => p.evaluate(() => [(document.getElementById('pace') as HTMLInputElement).value, document.getElementById('paceVal')!.textContent]), stored = () => p.evaluate(() => localStorage.getItem('sustain-pace'));
  await p.locator('.item', { hasText: 'Проба' }).getByRole('button', { name: 'Петь' }).click(); await p.locator('#openSettings').click(); assert.deepEqual(await at(), ['60', '60%'], 'what was chosen before stays');
  const slider = p.locator('#pace'); await slider.focus();
  for (let k = 70; k <= 300; k += 10) { await p.keyboard.press('ArrowRight'); assert.deepEqual(await at(), [String(k), k + '%']); assert.equal(await stored(), String(k)); }
  await p.keyboard.press('ArrowRight'); assert.equal((await at())[0], '300'); await p.keyboard.press('Home'); assert.equal((await at())[0], '50');
  // The finger on a phone: every step has its own place.
  await p.setViewportSize({ width: 360, height: 640 }); const box = (await slider.boundingBox())!, got = new Set<string>();
  for (let x = 0; x <= box.width; x += 3) { await p.mouse.click(box.x + Math.min(x, box.width - 1), box.y + box.height / 2); got.add((await at())[0]!); }
  assert.equal(got.size, 26);
  // [percent, seconds to hold], as they had been stored: half a second was the usual pace. Into the range and to a step; nothing or nonsense is the default.
  for (const [old, now] of [[[null, '0.5'], 100], [[null, '0.3'], 60], [[null, '1'], 200], [[null, '2'], 300], [[null, '0.1'], 50], [[null, '0.4'], 80], [[null, 'abc'], 100], [[null, null], 100], [['150', '1'], 150], [['77', null], 80], [['900', null], 300], [['0', null], 50], [['', '1'], 200]] as const) {
    await p.evaluate(v => { sessionStorage.setItem('old', JSON.stringify(v)); }, old); await p.reload(); await p.locator('.chip').first().waitFor();
    assert.deepEqual(await at(), [String(now), now + '%'], `stored: ${old}`);
  }
} };
// A song with its own tempo keeps it to a millisecond, whatever the lengths of its notes.
for (const [pace, times] of [['100', 1], ['50', 0.5], ['200', 2]] as const) CASES[`its own tempo, ${pace}%`] = { set: { pace }, async run({ p, song, press, clear, notes }) {
  await song('Ритм'); await clear(); await press('playSong'); await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 15_000 });
  const all = await notes(), beat = 0.5 * times, pause = Math.max(0.5, beat), at = [0, 1, 1.5, 3].map(b => b * beat), next = 5 * beat + pause; // Темп: 120
  const want = [...at, ...at.map(t => t + next), 2 * next, 2 * next + beat];
  assert.equal(all.length, want.length); all.forEach((n, i) => { near(n.at - all[0]!.at, want[i]!, 0.003, `note ${i + 1}`); assert.ok(!n.cut); });
} };
// "▶ Фраза" and "▶ Песня" ask for the microphone themselves; the sample does not wait for the answer.
for (const [id, count] of [['playPhrase', 3], ['playSong', 8]] as const) CASES[`${id} records`] = { set: { pace: '200' }, mic: 'late', async run({ p, song, press, clear, notes, state, button, loud, answer, asked, recorded, log, dialogs }) {
  await song('Проба'); await press('prevPhrase'); await press('prevPhrase'); await clear();
  const began = await p.evaluate(() => performance.now() / 1000); await press(id);
  await p.waitForFunction(() => (window as any).__state() === '0 - now -', undefined, { timeout: 4000 });
  assert.ok(await loud() > 0.01, 'the sample sounds while the browser asks'); assert.equal((await recorded()).button, 'Начать');
  await answer(true); assert.equal(await state(), '0 - now -', 'the place is kept');
  await p.waitForFunction(n => { const w = window as any, c = w.__tap.context, all = w.__notes.filter((x: any) => x.ctx === c); return all.length === n && all[n - 1].end < c.currentTime; }, count, { timeout: 15_000 });
  await p.waitForTimeout(400);
  const all = await notes(), lens = [1, 1, 1, 1, 2, 1, 1, 1].map(b => b * BEAT);
  near(all[0]!.at, began, 0.5, 'the sample starts at once'); assert.ok(all.every(n => !n.cut), 'a note was cut'); paced(all, lens, [3, 5], BEAT);
  assert.ok((await log()).some(x => x[0] === '0 - skip now'), 'recorded from the second note on');
  assert.ok(await loud() < 0.002); assert.equal(await button(), '▶ Песня');
  const first = await recorded(); assert.equal(first.button, 'Стоп', 'the recording goes on after the sample'); assert.ok(first.on);
  for (const again of ['playSong', 'playPhrase']) {
    await press(again); await p.waitForTimeout(500);
    const now = await recorded(); assert.equal(now.button, 'Стоп'); assert.ok(now.long > first.long, 'the graph was started anew'); assert.equal(await asked(), 1, 'the recording was started again');
  }
  await press('playSong'); await p.waitForTimeout(300); await clear(); await press('start'); await p.waitForTimeout(1700);
  const end = await recorded(); assert.equal(end.button, 'Начать'); assert.ok(!end.on, 'the microphone is let go');
  assert.equal(await button(), '▶ Песня'); assert.ok(await loud() < 0.002, '"Стоп" stops the sample too'); assert.equal((await notes()).length, 0); assert.deepEqual(dialogs, []);
} };
CASES['stopped while the browser asks'] = { set: { pace: '200' }, mic: 'late', async run({ p, song, press, answer, asked, recorded, loud, button, state, dialogs }) {
  const drop: Record<string, () => Promise<unknown>> = {
    'the song again': async () => { await press('playSong'); await p.waitForTimeout(500); await press('playSong'); },
    'a short note': async () => { await press('playSong'); await p.waitForTimeout(500); await press('play'); },
    'another mode': async () => { await press('playPhrase'); await p.waitForTimeout(500); await press('modeNote'); },
    'the phrase is over': async () => { await press('playPhrase'); await p.waitForTimeout(4500); },
  };
  let n = 0;
  for (const [what, act] of Object.entries(drop)) for (const yes of [true, false]) {
    await song('Проба'); await act(); await p.waitForTimeout(200); if (what !== 'a short note') assert.ok(await loud() < 0.002, what);
    assert.equal(await asked(), ++n); await p.evaluate(yes => (window as any).__answer(yes), yes); await p.waitForTimeout(600);
    const { button: text, on } = await recorded(); assert.equal(text, 'Начать', `${what}: recording by itself`); assert.ok(!on, `${what}: the microphone is still on`);
    assert.ok(await p.locator('#start').isEnabled()); assert.deepEqual(dialogs, []);
  }
  // Another sample before the answer: the question is the same, the answer is for the new one.
  await song('Проба'); await press('playSong'); await p.waitForTimeout(300); await press('playSong'); await press('playPhrase'); await p.waitForTimeout(300);
  await answer(true); assert.equal(await asked(), ++n); assert.equal(await state(), '0 now - -'); assert.ok(await loud() > 0.01); await press('start');
  // Holding the note before the answer means singing, as without the song.
  await song('Проба'); await press('playSong'); await p.waitForTimeout(300); await p.locator('#play').hover(); await p.mouse.down(); await p.waitForTimeout(500);
  await answer(true); assert.equal(await asked(), ++n); assert.equal(await button(), '▶ Песня'); assert.ok(await loud() > 0.01); await p.mouse.up();
} };
for (const mic of ['refused', 'none'] as const) CASES[`only listening, microphone ${mic}`] = { set: { pace: '100' }, mic, async run({ p, song, press, clear, notes, state, log, message, recorded, loud, button, reach, dialogs }) {
  for (const id of ['playPhrase', 'playSong', 'playPhrase']) {
    await song('Проба'); await press('prevPhrase'); await press('prevPhrase'); await clear(); await press(id); await p.waitForTimeout(400);
    assert.ok(await loud() > 0.01, 'the sample sounds'); assert.match(await message(), /^Без записи/);
    await p.waitForFunction(() => (window as any).__state() === '0 - - now', undefined, { timeout: 4000 }); assert.match(await message(), /^Без записи/, 'the line stays for the phrase');
    if (id === 'playSong') { await reach(1); assert.equal(await message(), ''); await press(id); assert.equal(await button(), '▶ Песня'); }
    else { await p.waitForTimeout(1000); assert.equal((await notes()).length, 3); assert.equal(await state(), '0 - - now'); }
    assert.ok((await notes()).slice(0, 3).every(n => !n.cut)); assert.ok(!(await log()).some(x => /skip|done/.test(x[0])));
    assert.equal((await recorded()).button, 'Начать'); assert.deepEqual(dialogs, [], 'no window for a listener');
  }
  await press('start'); await p.waitForTimeout(300); assert.equal(dialogs.length, 1); assert.match(dialogs[0]!, /^Нет доступа к микрофону/); assert.equal((await recorded()).button, 'Начать');
  if (mic === 'none') return;
  // Allowed in the settings of the browser and started by hand while the song plays: it leads from where it is.
  await song('Проба'); await press('playSong'); await reach(1); await p.evaluate(() => { (window as any).__mic = 'given'; }); await clear();
  await press('start'); await p.locator('#start.recording').waitFor(); assert.match(await state(), /^1 /, 'the place is kept'); assert.equal(await button(), '■ Песня');
  await reach(2); assert.ok((await notes()).every(n => !n.cut)); assert.equal(dialogs.length, 1);
} };
CASES['forgotten after the phrase'] = { async run({ p, song, press, message, recorded }) {
  await song('Проба'); await press('playPhrase'); const began = Date.now(); // sounds for 1.3 s
  await p.waitForTimeout(28_000); assert.equal((await recorded()).button, 'Стоп');
  await p.locator('#start:not(.recording)').waitFor({ timeout: 10_000 });
  const took = (Date.now() - began) / 1000; assert.ok(took > 30.5 && took < 36, `stopped after ${took} s`); assert.match(await message(), /было тихо/); assert.ok(!(await recorded()).on);
} };

try {
  const only = after('--part'), dist = after('--dist') || 'dist', bad: string[] = [];
  const queue = engines.flatMap(engine => Object.entries(CASES).filter(([n]) => n.includes(only)).map(([name, c]) => ({ engine, name, c }))).sort((a, b) => Number(/five|three|forgotten/.test(b.name)) - Number(/five|three|forgotten/.test(a.name)));
  const silent = voice(join(tmp, 'silent.wav'), [], 1);
  let n = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let job; (job = queue.shift());) {
      const { engine, name, c } = job, { server, origin, invite } = await startApp(dist, join(tmp, n++ + '.db')), browser = await launch(engine, silent);
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } }); p.setDefaultTimeout(10_000);
        const { pace, sound } = { ...DEFAULT, ...c.set };
        await p.context().addInitScript(...await enter(origin, invite)); await p.context().addInitScript(spy, c.mic ?? 'given');
        await p.context().addInitScript(set => { try { for (const [k, v] of Object.entries(set)) localStorage.setItem(k, v); const old = JSON.parse(sessionStorage.getItem('old') ?? 'null'); if (old) for (const [i, k] of ['sustain-pace', 'sustain-need'].entries()) if (old[i] === null) localStorage.removeItem(k); else localStorage.setItem(k, old[i]); } catch { /* about:blank */ } }, { 'sustain-pace': pace, 'sustain-sound': sound, 'sustain-tol': '20', 'sustain-exact': '1' });
        const loaded = sound === 'tone' ? null : p.waitForResponse(r => r.url().endsWith(`/sounds/${sound}.mp3`));
        await p.goto(origin); await loaded; if (loaded) await p.waitForTimeout(1500);
        const click = (text: string) => p.getByRole('button', { name: text, exact: true }).first().click();
        const library = async () => { await click('Настройки'); await click('Мои песни'); };
        await library();
        for (const text of [SHORT, SLOW, QUARTERS, RHYTHM, many('Быстрая', ':0.125'), many('Длинная', '')]) { await click('Вписать ноты руками'); await p.locator('textarea').fill(text); await click('Сохранить'); await p.locator('.name', { hasText: /: (.*)/.exec(text)![1]! }).waitFor(); }
        const dialogs: string[] = []; p.on('dialog', d => { dialogs.push(d.message()); void d.accept(); });
        const stage: Stage = {
          p, dialogs, press: id => p.locator('#' + id).click(),
          song: async title => {
            if (!await p.locator('#view').isVisible()) await library();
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
          answer: async yes => { await p.evaluate(yes => (window as any).__answer(yes), yes); if (yes) await p.locator('#start.recording').waitFor(); },
          asked: () => p.evaluate(() => (window as any).__asked),
          recorded: () => p.evaluate(() => ({
            button: document.getElementById('start')!.textContent!, on: !!((window as any).__stream as MediaStream | undefined)?.getTracks().some(t => t.readyState === 'live'),
            long: parseFloat(document.getElementById('elapsed')!.textContent!.replace(',', '.')),
          })),
          message: async () => (await p.locator('#songMsg').textContent())!,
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
