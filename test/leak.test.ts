import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Leak } from '../src/client/leak.ts';
import { detectPitch } from '../src/client/pitch.ts';

const freq = (m: number) => 440 * 2 ** ((m - 69) / 12);
/** What the page plays: a triangle, as its own tone; from `on` to `off`, s. */
const tone = (rate: number, secs: number, midi: number, on: number, off: number) => Float32Array.from({ length: rate * secs }, (_, i) => {
  const t = i / rate, x = (t * freq(midi)) % 1; return 0.25 * Math.max(0, Math.min(1, (t - on) / 0.04, (off - t) / 0.08)) * (4 * Math.abs(x - 0.5) - 1);
});
/** A voice that wanders by a few cents, as every voice does. */
function sing(to: Float32Array, rate: number, midi: number, from: number, till: number, rms: number) {
  let phase = 0;
  for (let i = Math.round(from * rate); i < till * rate; i++) {
    const t = i / rate - from; phase += 2 * Math.PI * freq(midi + (4 + 6 * Math.sin(34 * t) + 5 * Math.sin(6 * t)) / 100) / rate;
    to[i]! += rms * 1.25 * Math.min(1, t / 0.03, (till - from - t) / 0.05) * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.27 * Math.sin(3 * phase));
  }
}
/** Turns the microphone on at 0.5 s and gives the part of the looks at which a voice is heard; while it is unsure, what follows decides.
    Now and then the browser gives the two sounds of slightly different moments. */
function listen(rate: number, played: Float32Array, gain: number, delay: number, voice?: (mic: Float32Array) => void) {
  const mic = Float32Array.from(played, (_, i) => gain * (played[i - Math.round(delay * rate)] ?? 0) + 0.0008 * Math.sin(i * i % 1009));
  voice?.(mic); mic.fill(0, 0, rate / 2);
  const leak = new Leak(rate), last = (a: Float32Array, end: number) => { const b = new Float32Array(Leak.length); b.set(a.subarray(Math.max(0, end - b.length), end), Math.max(0, b.length - end)); return b; };
  const out: { t: number; f: number | null }[] = [];
  let maybe: typeof out = [];
  for (let t = 0.52, n = 0; t < played.length / rate; t += 1 / 60, n++) {
    const end = Math.floor(t * rate / 128) * 128, m = last(mic, end), heard = leak.hears(m, last(played, n % 30 ? end : end + 256), t * 1000), f = detectPitch(m.subarray(-4096), rate), look = { t, f: heard === 'voice' ? f : null };
    out.push(look);
    if (heard === 'unsure' && f) { maybe.push(look); continue; }
    if (look.f) for (const o of maybe) o.f = f;
    maybe = [];
  }
  return (from: number, to: number) => { const part = out.filter(o => o.t >= from && o.t < to); return part.filter(o => o.f).length / part.length; };
}

test('a leak alone is not a voice, whatever its delay and level, nor just after the sample', () => {
  for (const rate of [44100, 48000, 96000]) for (const [gain, delay] of [[0.03, 0.02], [0.1, 0.1], [0.4, 0.2]] as const) if (rate < 96000 || delay < 0.2)
    assert.equal(listen(rate, tone(rate, 2.5, 60, 0.1, 1.7), gain, delay)(0.5, 2.5), 0, `${rate}, ${gain}, ${delay}`);
});
test('a voice on the very note of the sample is heard, and so is the short silence before the next one', () => {
  for (const rate of [44100, 48000]) for (const [gain, delay] of [[0, 0], [0.03, 0.2], [0.1, 0.05]] as const) {
    const heard = listen(rate, tone(rate, 4, 60, 0.1, 9), gain, delay, mic => { sing(mic, rate, 60, 1.5, 2.5, 0.06); sing(mic, rate, 60, 2.7, 3.9, 0.06); });
    const what = `${rate}, ${gain}, ${delay}`;
    assert.equal(heard(1.6, 2.45), 1, what); assert.ok(heard(2.55, 2.75) < 0.5, what + ': the pause'); assert.equal(heard(2.8, 3.8), 1, what);
  }
});
test('without a sample nothing is held back; with one a voice there from the first moment is soon heard', () => {
  const rate = 48000, quiet = (mic: Float32Array) => sing(mic, rate, 60, 0, 3, 0.008);
  assert.equal(listen(rate, new Float32Array(rate * 3), 0, 0, quiet)(0.65, 2.9), 1);
  assert.equal(listen(rate, tone(rate, 3, 60, 0.1, 9), 0.01, 0.05, quiet)(0.65, 2.9), 1);
});
test('a voice hardly louder than the leak, in a quiet microphone, is heard at once and without holes', () => {
  // The sample as it is while recording, with an rms of about 0.045.
  for (const rate of [44100, 48000]) for (const [gain, delay, rms] of [[0.05, 0.06, 0.005], [0.1, 0.12, 0.006], [0.1, 0.3, 0.01], [0.2, 0.2, 0.012]] as const) for (const from of [0, 1.5]) {
    const played = tone(rate, 5, 60, 0.1, 9).map(x => x * 0.3), heard = listen(rate, played, gain, delay, mic => sing(mic, rate, 60, from, 3.5, rms)), what = `${rate}, ${gain}, ${delay}, ${rms}, from ${from}`;
    assert.equal(heard(Math.max(from + 0.15, 0.65), 3.4), 1, what); assert.equal(heard(from ? 3.75 : 4.15, 5), 0, what + ': the leak after it');
    if (from) assert.equal(heard(0.5, 1.45), 0, what + ': the leak before it');
  }
});
