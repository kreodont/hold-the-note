// The sample on its way to the speakers (which stay silent, see browser.ts): held by a finger, together with singing, offline, and what an iPhone is told.
//   node e2e/sound.ts [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { launch } from './browser.ts';
import { wav } from './mic.ts';
import { startApp } from './start.ts';

const engines = [chromium, webkit].filter(b => !process.argv.some(a => a === 'chromium' || a === 'webkit') || process.argv.includes(b.name()));
const tmp = mkdtempSync(join(tmpdir(), 'htn-sound-')), mic = wav(join(tmp, 'mic.wav'));

/** Writes down, in order, what the page asks of the browser; `iphone` adds navigator.audioSession. */
function spy({ iphone, refuse }: { iphone: boolean; refuse: boolean }) {
  const calls: string[] = [], w = window as any; w.calls = calls;
  const connect = AudioNode.prototype.connect as any;
  AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
    if (to instanceof AudioDestinationNode && to.context instanceof AudioContext) calls.push('sound');
    return connect.call(this, to, ...rest);
  } as any;
  if (iphone) { let type = 'auto'; Object.defineProperty(navigator, 'audioSession', { value: { get type() { return type; }, set type(v) { type = v; calls.push(v); } } }); }
  const media = navigator.mediaDevices, get = media.getUserMedia.bind(media);
  media.getUserMedia = async (c: any) => {
    calls.push('microphone');
    if (refuse) throw new Error('refused');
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

async function run(engine: typeof chromium) {
  const { server, origin } = await startApp('dist', join(tmp, engine.name() + '.db')), step = (s: string) => console.log(`${engine.name()}: ${s}`);
  const browser = await launch(engine, mic);
  const open = async (what: { iphone: boolean; refuse: boolean }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true }); ctx.setDefaultTimeout(15_000);
    await ctx.addInitScript(spy, what);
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
      part({ iphone: false, refuse: false }, async p => {
        for (const sound of ['tone', 'piano', 'choir']) {
          await p.locator('#openSettings').tap();
          await Promise.all([sound === 'tone' ? null : p.waitForResponse(r => r.url().endsWith(`/sounds/${sound}.mp3`) && r.ok()), p.locator('#sound').selectOption(sound)]);
          await p.locator('#closeSettings').tap(); await p.waitForTimeout(1500);
          const lift = await finger(p); await p.waitForTimeout(3000);
          const held = await loud(p); await lift(); await p.waitForTimeout(450); const after = await loud(p);
          assert.ok(held > 0.01 && after < 0.002, `${sound}: held ${held}, lifted ${after}`);
        }
        await p.context().setOffline(true);
        await p.locator('#nextPhrase').tap(); await p.locator('#prevPhrase').tap();
        const lift = await finger(p); await p.waitForTimeout(600); assert.ok(await loud(p) > 0.01, 'silent offline'); await lift();
        step('tone, piano and choir sound while a finger holds the button, also offline on an open page');
      }),
      part({ iphone: false, refuse: false }, async p => {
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
      part({ iphone: true, refuse: false }, async p => {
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
        await p.locator('#playPhrase').tap(); await p.waitForFunction(() => (window as any).calls.includes('sound')); const before = await calls(p);
        assert.equal(before.find(c => c !== 'sound'), 'playback'); assert.ok(before.includes('sound'));
        await p.locator('#start').tap(); await p.waitForFunction(() => (window as any).calls.includes('playback'));
        assert.deepEqual(await calls(p), ['play-and-record', 'microphone', 'playback']);
        step('iPhone: a refused microphone gives "playback" back');
      }),
    ]);
  } finally { await browser.close(); server.kill(); }
}
const results = await Promise.allSettled(engines.map(run));
rmSync(tmp, { recursive: true, force: true });
for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
