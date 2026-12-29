// The sample on its way to the speakers (which stay silent, see browser.ts): held by a finger, together with singing, offline, and what an iPhone is told.
//   node e2e/sound.ts [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { enter, startApp } from './start.ts';

const engines = [chromium, webkit].filter(b => !process.argv.some(a => a === 'chromium' || a === 'webkit') || process.argv.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-sound-')), mic = wav(join(tmp, 'mic.wav'));

type Phone = { iphone?: boolean; refuse?: boolean; slow?: boolean; /** the sound stops for a moment while the microphone is turned on */ pause?: boolean };
/** Writes down, in order, what the page asks of the browser; `iphone` adds navigator.audioSession. */
function spy({ iphone, refuse, slow, pause }: Phone) {
  const calls: string[] = [], w = window as any; w.calls = calls; w.ears = [];
  const connect = AudioNode.prototype.connect as any;
  AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
    if (to instanceof AudioDestinationNode && to.context instanceof AudioContext) {
      calls.push('sound');
      const ear = to.context.createAnalyser(); connect.call(this, ear); w.ears.push(ear); // each note separately
    }
    return connect.call(this, to, ...rest);
  } as any;
  if (iphone) { let type = 'auto'; Object.defineProperty(navigator, 'audioSession', { value: { get type() { return type; }, set type(v) { type = v; calls.push(v); } } }); }
  if (slow) { // sound is not allowed until the test sets window.allowed
    const state = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state')!.get!, resume = AudioContext.prototype.resume;
    Object.defineProperty(AudioContext.prototype, 'state', { get() { return w.allowed ? state.call(this) : 'suspended'; } });
    AudioContext.prototype.resume = async function () { while (!w.allowed) await new Promise(d => setTimeout(d, 20)); return resume.call(this); };
  }
  const media = navigator.mediaDevices, get = media.getUserMedia.bind(media);
  media.getUserMedia = async (c: any) => {
    calls.push('microphone');
    if (refuse) throw new Error('refused');
    if (pause) { await new Promise(d => setTimeout(d, 500)); await w.__tap.context.suspend(); calls.push('pause'); await new Promise(d => setTimeout(d, 200)); }
    return get(c);
  };
  const stop = MediaStreamTrack.prototype.stop;
  MediaStreamTrack.prototype.stop = function () { calls.push('microphone off'); stop.call(this); };
}
const calls = (p: Page) => p.evaluate(() => (window as any).calls.splice(0) as string[]);
const loud = (p: Page) => p.evaluate(() => {
  const level = (a: AnalyserNode) => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return Math.sqrt(b.reduce((x, v) => x + v * v, 0) / b.length); }, w = window as any;
  if (level(w.__out)) throw new Error('the check can be heard');
  return level(w.__tap);
});

/** Which notes sound (by the order they were started) from now on, and the sharpest step in the sum: a click. */
const listen = (p: Page, ms: number) => p.evaluate(ms => new Promise<{ heard: number[]; most: number; step: number }>(done => {
  const w = window as any, heard = new Set<number>(), until = performance.now() + ms; let most = 0, step = 0;
  const read = (a: AnalyserNode) => { const b = new Float32Array(a.fftSize); a.getFloatTimeDomainData(b); return b; };
  const look = () => {
    const now = (w.ears as AnalyserNode[]).flatMap((e, i) => read(e).slice(-256).some(v => Math.abs(v) > 1e-3) ? [i] : []);
    now.forEach(i => heard.add(i)); most = Math.max(most, now.length);
    const all = read(w.__tap); for (let i = 1; i < all.length; i++) step = Math.max(step, Math.abs(all[i]! - all[i - 1]!));
    if (performance.now() < until) requestAnimationFrame(look); else done({ heard: [...heard], most, step });
  };
  look();
}), ms);
const started = (p: Page) => p.evaluate(() => (window as any).ears.length as number);
const waitSound = (p: Page) => p.waitForFunction(() => (window as any).ears.some((a: AnalyserNode) => { const b = new Float32Array(256); a.getFloatTimeDomainData(b); return b.some(v => Math.abs(v) > 0.02); }));

async function run(engine: typeof chromium) {
  const { server, origin, invite } = await startApp('dist', join(tmp, engine.name() + '.db')), step = (s: string) => console.log(`${engine.name()}: ${s}`);
  const browser = await launch(engine, mic);
  const member = await enter(origin, invite);
  const open = async (what: Phone) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }); ctx.setDefaultTimeout(15_000);
    await ctx.addInitScript(spy, what); await ctx.addInitScript(...member);
    const p = await ctx.newPage(); await p.goto(origin); await p.locator('#modeSong').tap();
    return p;
  };
  /** A finger on the note button. Chromium takes a real touch; Playwright cannot hold one in WebKit, so there the page gets its events. */
  const finger = async (p: Page) => {
    const b = (await p.locator('#play').boundingBox())!, x = b.x + b.width / 2, y = b.y + b.height / 2;
    if (engine === chromium) {
      const cdp = await p.context().newCDPSession(p);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      return () => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    const send = (type: string) => p.evaluate(([type, x, y]) => { document.elementFromPoint(x as number, y as number)!.dispatchEvent(new PointerEvent(type as string, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x as number, clientY: y as number })); }, [type, x, y] as const);
    await send('pointerdown');
    return () => send('pointerup');
  };
  const part = async (what: Parameters<typeof open>[0], work: (p: Page) => Promise<void>) => { const p = await open(what); try { await work(p); } finally { await p.context().close(); } };
  try {
    await Promise.all([
      part({}, async p => {
        for (const sound of ['tone', 'piano', 'choir']) {
          await p.locator('#openSettings').tap();
          await Promise.all([sound === 'tone' ? null : p.waitForResponse(r => r.url().endsWith(`/sounds/${sound}.mp3`) && r.ok()), p.locator('#sound').selectOption(sound)]);
          await p.locator('#closeSettings').tap(); await p.waitForTimeout(1500);
          const lift = await finger(p); await p.waitForTimeout(3000); // recording by now, so the sample is soft
          const held = await loud(p); await lift(); await p.waitForTimeout(450); const after = await loud(p);
          assert.ok(held > 0.004 && after < 0.002, `${sound}: held ${held}, lifted ${after}`);
        }
        await p.context().setOffline(true);
        await p.locator('#nextPhrase').tap(); await p.locator('#prevPhrase').tap();
        const lift = await finger(p); await p.waitForTimeout(600); assert.ok(await loud(p) > 0.01, 'silent offline'); await lift();
        step('tone, piano and choir sound while a finger holds the button, also offline on an open page');
      }),
      part({}, async p => {
        // The voice sings C4 while the sample of the same C4 is held; the phrase begins with three C4.
        await p.locator('#start').tap(); await p.locator('#start.recording').waitFor();
        const lift = await finger(p); await p.waitForTimeout(200); await calls(p);
        await p.locator('.chip.done').first().waitFor(); await p.locator('.chip.done').nth(1).waitFor();
        assert.ok(await loud(p) > 0.01, 'the held sample stopped when the syllable changed');
        assert.deepEqual(await calls(p), [], 'the sample was started again');
        await p.locator('.chip').nth(3).tap({ force: true }); // F4: the finger still holds the old note
        assert.ok(await loud(p) > 0.01, 'the held sample stopped after a tap on a syllable');
        assert.deepEqual(await p.locator('.chip').evaluateAll(c => c.slice(0, 4).map(e => e.className)), ['chip done', 'chip done', 'chip skip', 'chip now']);
        await p.locator('.chip').nth(0).tap({ force: true }); assert.equal(await p.locator('.chip.skip').count(), 0, 'going back forgets what was skipped');
        await lift(); await p.waitForTimeout(400); assert.ok(await loud(p) < 0.002);
        await p.locator('#start').tap();
        step('singing together with the held sample counts, the sample goes on when the syllable changes; skipped syllables do not look sung');
      }),
      ...['tone', 'choir'].map(sound => part({}, async p => {
        if (sound !== 'tone') { await p.locator('#openSettings').tap(); await Promise.all([p.waitForResponse(r => r.url().endsWith(`/sounds/${sound}.mp3`)), p.locator('#sound').selectOption(sound)]); await p.locator('#closeSettings').tap(); await p.waitForTimeout(1000); }
        await p.evaluate(() => { const n = document.getElementById('need') as HTMLSelectElement; n.value = '1'; });
        const press = { note: '#play', phrase: '#playPhrase', song: '#playSong' };
        for (const [a, b] of [['note', 'note'], ['phrase', 'phrase'], ['note', 'phrase'], ['phrase', 'note'], ['note', 'song'], ['song', 'phrase'], ['phrase', 'song'], ['song', 'note']] as const) {
          await p.locator(press[a]).tap(); await waitSound(p);
          const old = await started(p), change = listen(p, 400);
          await p.locator(press[b]).tap();
          if (sound === 'tone') assert.ok((await change).step < 0.03, `${a}, ${b}: a click of ${(await change).step}`); else await change;
          const { heard, most } = await listen(p, 1700); // long enough for the next note of the old phrase
          assert.ok(heard.length && heard.every(i => i >= old) && most === 1, `${sound}, ${a}, ${b}: started ${old}, then heard ${heard}, ${most} at once`);
        }
        const other = { 'another phrase': () => p.locator('#nextPhrase').tap(), 'another mode': () => p.locator('#modeNote').tap(), 'another sound': async () => { await p.locator('#sound').evaluate(e => { (e as HTMLSelectElement).value = 'piano'; e.dispatchEvent(new Event('change')); }); } };
        for (const [what, change] of Object.entries(other)) {
          await p.locator('#modeSong').tap(); await p.locator('#playPhrase').tap(); await waitSound(p);
          await change(); await p.waitForTimeout(150);
          assert.deepEqual((await listen(p, 1500)).heard, [], `${sound}: still sounds after ${what}`);
        }
        await p.locator('#modeSong').tap(); await p.locator('#playPhrase').tap(); await waitSound(p);
        await p.locator('#start.recording').waitFor(); await p.locator('#start').tap();
        assert.deepEqual((await listen(p, 1500)).heard.slice(1), [], `${sound}: still sounds after "Стоп"`);
        step(`${sound}: only the last sample is heard whatever was pressed before${sound === 'tone' ? ', no clicks' : ''}; another phrase, mode or sound stops it`);
      })),
      part({ slow: true }, async p => {
        // The phone allows sound late and the piano loads slowly: what was pressed first must not come up afterwards.
        await p.route('**/sounds/piano.mp3', async r => { await new Promise(d => setTimeout(d, 1500)); await r.continue(); });
        await p.locator('#sound').evaluate(e => { (e as HTMLSelectElement).value = 'piano'; e.dispatchEvent(new Event('change')); });
        await p.locator('#play').dispatchEvent('click', { detail: 0 }); await p.locator('#play').dispatchEvent('click', { detail: 0 }); await p.locator('#playPhrase').dispatchEvent('click');
        await p.evaluate(() => { (window as any).allowed = true; }); await waitSound(p);
        const { heard, most } = await listen(p, 3000);
        assert.equal(await started(p), await p.locator('.chip').count(), 'only the notes of the phrase were started');
        assert.ok(heard.length > 1 && most === 1);
        step('a sample still waiting to start is dropped by the next press');
      }),
      part({ iphone: true }, async p => {
        await calls(p);
        const note = async (n: number) => { const lift = await finger(p); await p.waitForFunction(n => (window as any).calls.filter((c: string) => c === 'sound').length === n, n); await lift(); };
        await note(1);
        await p.locator('#start').tap(); await p.locator('#start.recording').waitFor();
        await note(2);
        await p.locator('#start').tap(); await p.locator('#start:not(.recording)').waitFor();
        await note(3);
        const list = await calls(p), first = list.indexOf('sound');
        assert.deepEqual(list.slice(first), ['sound', 'play-and-record', 'microphone', 'sound', 'microphone off', 'playback', 'sound']);
        step('iPhone: "playback" while only playing, "play-and-record" before the microphone, back after Stop');
      }),
      part({ iphone: true, refuse: true }, async p => {
        p.on('dialog', d => d.accept());
        await calls(p); await p.locator('#playPhrase').tap(); await p.waitForFunction(() => (window as any).calls.includes('sound')); await p.waitForTimeout(300);
        const before = await calls(p); assert.equal(before[0], 'play-and-record', 'before the first note');
        assert.deepEqual(before.filter(c => c !== 'sound'), ['play-and-record', 'microphone', 'playback']); assert.ok(await loud(p) > 0.01, 'the sample goes on');
        await p.locator('#start').tap(); await p.waitForFunction(() => (window as any).calls.includes('playback'));
        assert.deepEqual(await calls(p), ['play-and-record', 'microphone', 'playback']);
        step('iPhone: a refused microphone gives "playback" back');
      }),
      ...['#playPhrase', '#playSong'].map(id => part({ iphone: true, pause: true }, async p => {
        await calls(p); await p.locator(id).tap(); await waitSound(p); await p.locator('#start.recording').waitFor(); await waitSound(p);
        assert.ok((await listen(p, 1500)).heard.length > 1, 'the sample goes on');
        const list = await calls(p);
        assert.ok(list.indexOf('play-and-record') < list.indexOf('sound') && list.includes('pause'), String(list));
        assert.deepEqual(list.filter(c => c !== 'sound'), ['play-and-record', 'microphone', 'pause'], 'the session changes once, before the sample');
        assert.equal(await p.locator('#playSong').textContent(), id === '#playSong' ? '■ Песня' : '▶ Песня');
        await p.locator('#start').tap(); assert.deepEqual((await calls(p)).filter(c => c !== 'sound'), ['microphone off', 'playback']);
        step(`iPhone: ${id} changes the session before the sample, and a pause of the sound does not end it`);
      })),
    ]);
  } finally { await browser.close(); server.kill(); }
}
const results = await Promise.allSettled(engines.map(run));
rmSync(tmp, { recursive: true, force: true });
for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
