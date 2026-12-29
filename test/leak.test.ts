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
/** Turns the microphone on at 0.5 s and gives the pitch heard at each look. */
function listen(rate: number, played: Float32Array, gain: number, delay: number, voice?: (mic: Float32Array) => void) {
  const mic = Float32Array.from(played, (_, i) => gain * (played[i - Math.round(delay * rate)] ?? 0) + 0.0008 * Math.sin(i * i % 1009));
  voice?.(mic); mic.fill(0, 0, rate / 2);
  const leak = new Leak(rate), last = (a: Float32Array, end: number) => { const b = new Float32Array(Leak.length); b.set(a.subarray(Math.max(0, end - b.length), end), Math.max(0, b.length - end)); return b; };
  const out: { t: number; f: number | null }[] = [];
  for (let t = 0.52; t < played.length / rate; t += 1 / 60) {
    const end = Math.floor(t * rate), m = last(mic, end);
    out.push({ t, f: leak.only(m, last(played, end), t * 1000) ? null : detectPitch(m.subarray(-4096), rate) });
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
  assert.equal(listen(rate, tone(rate, 3, 60, 0.1, 9), 0.01, 0.05, quiet)(1.2, 2.9), 1);
});
