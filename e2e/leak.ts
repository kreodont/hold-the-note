// The sample leaks from the headphones into the microphone: later, quieter and coloured. Alone it is not a voice;
// a voice over it counts as without it. The leak is made of what the page really plays. Takes real time.
//   node e2e/leak.ts [chromium|webkit] [--part NAME] [--dist DIR]
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { voice, type Sung } from './mic.ts';
import { enter, startApp } from './start.ts';
import { ELOCHKA } from '../src/shared/elochka.ts';
import { parseSong } from '../src/shared/song.ts';

const args = process.argv.slice(2), engines = [chromium, webkit].filter(b => !args.some(a => a === 'chromium' || a === 'webkit') || args.includes(b.name()));
const after = (flag: string) => args.includes(flag) ? args[args.indexOf(flag) + 1]! : '';
const tmp = mkdtempSync(join(tmpdir(), 'htn-leak-'));

type Leak = { gain: number; delay: number; /** no lows, as from an earphone lying near */ thin?: boolean };
/** The microphone hears the leak, a little noise and, from the moment the test calls __sing, the voice. */
function leaky({ gain, delay, thin }: Leak) {
  const w = window as any;
  navigator.mediaDevices.getUserMedia = async () => {
    const c = w.__tap.context as AudioContext, to = c.createMediaStreamDestination(), late = c.createDelay(1), level = c.createGain(), color = c.createBiquadFilter();
    late.delayTime.value = delay; level.gain.value = gain; color.type = 'highpass'; color.frequency.value = thin ? 500 : 10;
    w.__tap.connect(late); late.connect(color); color.connect(level); level.connect(to);
    const noise = c.createBufferSource(), room = noise.buffer = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    room.getChannelData(0).forEach((_, i, a) => { a[i] = (Math.random() - 0.5) * 0.0015; });
    noise.loop = true; noise.connect(to); noise.start();
    w.__sing = async (data: string, loud: number, late?: number) => {
      const s = c.createBufferSource(), g = c.createGain(); g.gain.value = loud;
      s.buffer = await c.decodeAudioData(Uint8Array.from(atob(data), x => x.charCodeAt(0)).buffer); s.connect(g); g.connect(to);
      // Together with the sample, which begins 0.05 s after the press, or right now.
      if (late === undefined) s.start(); else { document.getElementById('playSong')!.click(); s.start(c.currentTime + 0.05 + late); }
    };
    return to.stream;
  };
}
// Nobody sings evenly: every note is a little off in its own way and wanders, but never leaves the corridor, so
// only the silence between them tells one from the next. The recorded voice has an rms of 0.24.
const living = (k: number) => (t: number) => [5, -6, 3, -4][k % 4]! + 6 * Math.sin(2 * Math.PI * 5.5 * t) + 5 * Math.sin(2 * Math.PI * (0.9 + 0.2 * k) * t + k);
/** The last note is held for `last`, the others for `len`. */
const song = (notes: number[], len = 0.9, gap = 0.2, last = len): Sung[] => notes.map((midi, k) => ({ midi, len: k === notes.length - 1 ? last : len, gap, off: living(k) }));
/** That phrase: its last note takes three beats of 0.64 s and starts anew if it leaves the corridor even for a moment, so it wanders
    less: a leak as loud as the voice adds some cents of its own. */
const TAKEN = song([60, 60, 60, 65], 0.9, 0.2, 1.8).map((n, k) => k < 3 ? n : { ...n, off: (t: number) => living(3)(t) / 2 });

type Stage = { p: Page; hold(): Promise<void>; lift(): Promise<void>; sing(notes: Sung[], loud?: number, /** presses "▶ Песня" and comes in so much later than it, s */ late?: number): Promise<void>; chips(): Promise<string>; number(id: string): Promise<number> };
type Case = { name: string; sound: string; leak: Leak; set?: Record<string, string>; run(s: Stage): Promise<void> };
/** Exactly as on the picture of the singer who kept silent: the last phrase of the common song, C4 C4 C4 F4. */
const PHRASE = { 'sustain-mode': 'song', 'sustain-phrase-elochka': '4', 'sustain-pace': '160', 'sustain-tol': '20', 'sustain-exact': '1' };
const silent = async ({ p, hold, lift, chips, number }: Stage) => {
  await hold();
  await p.waitForTimeout(5000); await lift(); await p.waitForTimeout(700);
  assert.equal(await chips(), 'now - - -', 'the leak has sung a syllable');
  assert.equal(await number('#rTotal'), 0, 'the leak is drawn as a voice');
};
const sings = async ({ p, hold, sing, chips }: Stage, loud: number, wait = 900) => {
  await hold(); await p.waitForTimeout(wait);
  await sing(TAKEN, loud);
  await p.waitForFunction(() => /Фраза спета: 4 из 4/.test(document.getElementById('songMsg')!.textContent!), undefined, { timeout: 8000 }).catch(async () => assert.fail('stuck at ' + await chips()));
};
const CASES: Case[] = [
  // Main: what was on the picture.
  { name: 'silent, choir', sound: 'choir', leak: { gain: 0.05, delay: 0.06 }, run: silent },
  { name: 'taken anew, choir', sound: 'choir', leak: { gain: 0.05, delay: 0.06 }, run: s => sings(s, 0.3) },
  { name: 'silent, tone', sound: 'tone', leak: { gain: 0.1, delay: 0.2 }, run: silent },
  { name: 'taken anew, tone', sound: 'tone', leak: { gain: 0.1, delay: 0.2 }, run: s => sings(s, 0.3) },
  { name: 'silent, piano', sound: 'piano', leak: { gain: 0.2, delay: 0.02, thin: true }, run: silent },
  { name: 'taken anew, piano', sound: 'piano', leak: { gain: 0.3, delay: 0.02 }, run: s => sings(s, 0.3) },
  { name: 'silent, loud choir', sound: 'choir', leak: { gain: 0.4, delay: 0.15 }, run: silent },
  { name: 'taken anew, singing before the recording', sound: 'choir', leak: { gain: 0.05, delay: 0.1 }, run: s => sings(s, 0.5, 0) },
  { name: 'quiet voice, hardly any leak', sound: 'choir', leak: { gain: 0.005, delay: 0.1 }, run: s => sings(s, 0.08) },
  // A raw microphone: the voice has an rms of 0.01 or less.
  { name: 'raw microphone, choir', sound: 'choir', leak: { gain: 0.05, delay: 0.12 }, run: s => sings(s, 0.04) },
  { name: 'raw microphone, choir, at once', sound: 'choir', leak: { gain: 0.05, delay: 0.2 }, run: s => sings(s, 0.04, 0) },
  { name: 'raw microphone, tone', sound: 'tone', leak: { gain: 0.05, delay: 0.06 }, run: s => sings(s, 0.04) },
  { name: 'raw microphone, piano', sound: 'piano', leak: { gain: 0.1, delay: 0.2, thin: true }, run: s => sings(s, 0.025, 0) },
  // The leak is as loud as the voice; on the note of the sample that does not matter.
  { name: 'raw microphone, as loud as the leak', sound: 'choir', leak: { gain: 0.2, delay: 0.12 }, async run({ p, hold, sing, chips }) {
    await hold(); await p.waitForTimeout(900); await sing(song([60, 60, 60]), 0.04); await p.waitForTimeout(3800);
    assert.equal(await chips(), 'done done done now');
  } },
  { name: 'one long note', sound: 'choir', leak: { gain: 0.05, delay: 0.06 }, async run({ p, hold, sing, chips }) {
    await hold(); await p.waitForTimeout(900); await sing(song([60], 4), 0.3); await p.waitForTimeout(3700);
    assert.equal(await chips(), 'done done done now', 'one breath passes the syllables of its note and stops at another');
  } },
  { name: 'phrase, silent', sound: 'tone', leak: { gain: 0.1, delay: 0.12 }, async run({ p, chips, number }) {
    await p.locator('#play').click(); await p.waitForTimeout(1200); // there is something to leak
    await p.locator('#start').click(); await p.locator('#start.recording').waitFor(); await p.locator('#playPhrase').click();
    await p.waitForTimeout(3800);
    assert.equal(await chips(), 'skip skip skip now'); assert.equal(await number('#rTotal'), 0, 'the leak is drawn as a voice');
  } },
  // The first phrase of the song has ten notes, the second is on by the end; two of them are the same.
  { name: 'song, silent', sound: 'choir', leak: { gain: 0.1, delay: 0.12 }, async run({ p, number }) {
    await p.locator('#play').click(); await p.waitForTimeout(1200);
    await p.locator('#playSong').click(); await p.locator('#start.recording').waitFor(); // from the first note on
    await p.waitForTimeout(9000);
    assert.equal(await p.locator('#phrase').inputValue(), '1'); assert.equal(await p.locator('.chip.done').count(), 0, 'the leak has sung a syllable'); assert.equal(await number('#rTotal'), 0, 'the leak is drawn as a voice');
  } },
  // The fastest pace: 0.12 s heard by mistake would be a syllable sung.
  ...([['tone', { gain: 0.1, delay: 0.12 }], ['piano', { gain: 0.2, delay: 0.02, thin: true }], ['choir', { gain: 0.1, delay: 0.2 }]] as const).map(([sound, leak]): Case => ({ name: `fastest, silent, ${sound}`, sound, leak, set: { 'sustain-pace': '50' }, async run({ p, number }) {
    await p.locator('#play').click(); await p.waitForTimeout(600);
    for (const id of ['#playPhrase', '#playSong']) {
      await p.locator(id).click(); await p.locator('#start.recording').waitFor(); let done = 0;
      for (const until = Date.now() + 8000; Date.now() < until; await p.waitForTimeout(50)) done = Math.max(done, await p.locator('.chip.done').count());
      assert.equal(done, 0, `${id}: the leak has sung a syllable`); assert.equal(await number('#rTotal'), 0, `${id}: the leak is drawn as a voice`);
    }
  } })),
  { name: 'song, singing along', sound: 'tone', leak: { gain: 0.1, delay: 0.12 }, set: { 'sustain-pace': '300' }, async run({ p, sing, chips }) {
    const { sections } = parseSong(ELOCHKA).song!, notes = sections[0]!.phrases[0]!.notes.map(n => n.midi);
    await p.locator('#play').click(); await p.waitForTimeout(1200);
    await p.locator('#start').click(); await p.locator('#start.recording').waitFor(); await p.locator('#playSong').click();
    await sing(song(notes, 1.12, 0.07, 3.4), 0.3);
    await p.waitForFunction(() => document.querySelectorAll('.chip').length === document.querySelectorAll('.chip.done').length, undefined, { timeout: 18_000 }).catch(async () => assert.fail('stuck at ' + await chips()));
  } },
  // The common song at its real speed, 0.4 s for a syllable: whoever sings it right, always a little behind, has it counted.
  // Not every syllable: it takes up to 0.2 s to tell a voice from the leak after a silence, so the first of a phrase may be lost.
  ...([['tone', 100, 0.03], ['tone', 100, 0.15], ['piano', 100, 0.08], ['choir', 100, 0.08], ['choir', 70, 0.05]] as const).map(([sound, percent, late]): Case => ({ name: `real speed, ${sound}, ${percent}%, ${late} s late`, sound, leak: { gain: 0.05, delay: 0.1 }, set: { 'sustain-pace': String(percent) }, async run({ p, sing }) {
    const { sections, tempo } = parseSong(ELOCHKA).song!, phrases = sections.flatMap(s => s.phrases), beat = 60 / tempo * percent / 100, want = phrases.map(x => x.notes.length);
    await p.locator('#play').click(); await p.waitForTimeout(700); await p.locator('#start').click(); await p.locator('#start.recording').waitFor(); await p.waitForTimeout(500);
    await p.evaluate(() => { const w = window as any, box = document.getElementById('chips')!; w.__most = {}; new MutationObserver(() => { const n = (document.getElementById('phrase') as HTMLSelectElement).value; w.__most[n] = Math.max(w.__most[n] ?? 0, box.querySelectorAll('.done').length); }).observe(box, { subtree: true, childList: true, attributes: true }); });
    let k = 0;
    await sing(phrases.flatMap(x => x.notes.map(({ midi, beats }, i) => { const all = beats * beat, gap = i === x.notes.length - 1 ? 0.2 * all : Math.min(0.06, all / 5); /* a breath out of the last note */ return { midi, len: all - gap, gap, off: living(k++) }; })), 0.1, late);
    await p.waitForFunction(() => document.getElementById('playSong')!.textContent === '▶ Песня', undefined, { timeout: 40_000 }); await p.waitForTimeout(300);
    const got = Object.values(await p.evaluate(() => (window as any).__most as Record<string, number>));
    console.log(`  ${sound}, ${percent}%, ${late}: ${got.join(' ')} of ${want.join(' ')}`);
    assert.equal(got.length, want.length);
    assert.ok(got.every((n, i) => n >= want[i]! - 2) && got.reduce((a, n) => a + n, 0) >= 0.9 * want.reduce((a, n) => a + n, 0), `${got.join(' ')} of ${want.join(' ')}`);
  } })),
  { name: 'the sample is over', sound: 'choir', leak: { gain: 0.1, delay: 0.2 }, async run({ p, hold, lift, sing, chips }) {
    await hold(); await p.waitForTimeout(1500); await lift(); await p.waitForTimeout(800); // as quiet as the leak was
    await sing(TAKEN, 0.04);
    await p.waitForFunction(() => document.querySelectorAll('.chip.done').length === 4, undefined, { timeout: 7000 }).catch(async () => assert.fail('stuck at ' + await chips()));
  } },
];
try {
  const only = after('--part'), dist = after('--dist') || 'dist', queue = engines.flatMap(engine => CASES.filter(c => c.name.includes(only)).map(c => ({ engine, c }))), bad: string[] = [];
  let n = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { // each of them listens in real time: not too many at once
    for (let job; (job = queue.shift());) {
      const { engine, c } = job, id = `${engine.name()}${n++}`, { server, origin, invite } = await startApp(dist, join(tmp, id + '.db')), browser = await launch(engine, voice(join(tmp, id + '.wav'), [], 1));
      try {
        const p = await browser.newPage({ viewport: { width: 1280, height: 800 } }); p.setDefaultTimeout(15_000);
        await p.context().addInitScript(...await enter(origin, invite)); await p.context().addInitScript(leaky, c.leak);
        await p.context().addInitScript(s => { try { for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v); } catch { /* about:blank */ } }, { ...PHRASE, 'sustain-sound': c.sound, ...c.set });
        const loaded = c.sound === 'tone' ? null : p.waitForResponse(r => r.url().endsWith(`/sounds/${c.sound}.mp3`));
        await p.goto(origin); await loaded; await p.waitForTimeout(700);
        const box = (await p.locator('#play').boundingBox())!;
        await c.run({
          p, lift: () => p.mouse.up(),
          async hold() { await p.mouse.move(box.x + 20, box.y + 20); await p.mouse.down(); await p.locator('#start.recording').waitFor(); },
          sing: (notes, loud = 1, late) => p.evaluate(([d, l, t]) => (window as any).__sing(d, l, t), [readFileSync(voice(join(tmp, id + '-sung.wav'), notes, 0.5)).toString('base64'), loud, late] as const),
          chips: () => p.locator('.chip').evaluateAll(all => all.map(e => e.className.slice(5) || '-').join(' ')),
          number: async at => parseFloat((await p.locator(at).textContent())!.replace(',', '.')),
        });
        console.log(`${engine.name()}: ${c.name}`);
      } catch (e) { bad.push(`${engine.name()}: ${c.name}: ${(e as Error).message.split('\n')[0]}`); }
      finally { await browser.close(); server.kill(); }
    }
  }));
  for (const b of bad) console.error('FAILED ' + b);
  if (bad.length) process.exitCode = 1;
} finally { rmSync(tmp, { recursive: true, force: true }); }
