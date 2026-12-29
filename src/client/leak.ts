// Tells a voice from our own sample that has leaked from the headphones into the microphone. We know what is
// being played, and a leak is the same sound, later and quieter: one delay and one gain for each partial explain
// all of it. A voice, even on the very note of the sample, wanders by itself, so a good part of it stays
// unexplained. How loud either is does not matter, so a quiet microphone is as good as a loud one.
const LONG = 32768, STEP = 128, SIZE = 1024; // samples: of the page's sound; the last two of one thinned out to about 12 kHz
const FRAME = 4096; // samples enough to tell one moment from another
const LATEST = 0.4; // s, the longest way out through the headphones and back through the microphone
const WHOLE = 47, FIRST = 32; // looks compared, about 0.5 s, and how many are needed to say that there is no voice
const WAKE = 0.25; // s, a microphone just turned on changes its level by itself
const LEAST = 0.1, ECHO = 0.4; // the unexplained part of a mere leak: noise, and the echo of a sample that changes
const LATER = 10; // looks, about 0.1 s: the echo of a room
const GOES_ON = 0.8; // a voice just heard needs less than this to begin with
const DOUBT = 500; // ms: for a moment a voice may sound just like the sample
const PAUSE = 6, DIP = 0.25 ** 2; // looks, and the power left: the voice has stopped, the sample goes on
const FAINT = 0.0008; // rms

const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const cos = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / SIZE)), sin = Float64Array.from({ length: SIZE / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / SIZE));
const POWER = SIZE * window.reduce((a, w) => a + w * w, 0) / 2; // of the spectrum of a signal with rms 1

function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < SIZE; i++) {
    let bit = SIZE >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { const a = re[i]!, b = im[i]!; re[i] = re[j]!; im[i] = im[j]!; re[j] = a; im[j] = b; }
  }
  for (let half = 1; half < SIZE; half *= 2) for (let i = 0; i < SIZE; i += 2 * half) for (let k = 0; k < half; k++) {
    const c = cos[k * SIZE / half / 2]!, s = sin[k * SIZE / half / 2]!, a = i + k, b = a + half, x = re[b]! * c - im[b]! * s, y = re[b]! * s + im[b]! * c;
    re[b] = re[a]! - x; im[b] = im[a]! - y; re[a]! += x; im[a]! += y;
  }
}

/** How many samples have come since the last time, by the sound itself: the page has its own clock, and what it gets of
    the two sounds at one moment is not always of one moment. */
function since(last: Float32Array, sound: Float32Array, about: number, most: number): number | null {
  for (let off = 0; off < LONG; off += 128) for (const n of [about - off, about + off]) if (n >= 0 && n <= most) {
    let i = 1; while (i < FRAME && Math.abs(sound[LONG - n - i]! - last[LONG - i]!) <= 0.01 * Math.abs(last[LONG - i]!)) i += 7;
    if (i >= FRAME) return n;
  }
  return null;
}

/** `unsure`: too little has been heard yet; what follows tells whether it was a voice. */
export type Heard = 'voice' | 'leak' | 'unsure';
type Spectrum = Float64Array; // real and imaginary parts in turn
type Gains = { delay: number; of: Map<number, [number, number]> };

export class Leak {
  static readonly length = LONG;
  private rate: number; private thin: number; private hop: number; private low: number; private bins: number; private late: number; private size: number;
  // The latest looks at the microphone and at the sample, in a ring; for each, how many in a row the microphone has been on.
  private X: Spectrum[]; private R: Spectrum[]; private on: Uint32Array; private at = 0; private have = 0;
  private re = new Float64Array(SIZE); private im = new Float64Array(SIZE);
  private last: { mic: Float32Array; played: Float32Array } | null = null; private lastAt = 0;
  private due = 0; private ahead = 0; // samples: from the end of the microphone to that of the next look; how much newer the played sound is
  private clear = false; private voiceAt = -Infinity; // a voice beyond doubt
  private alone: Gains | null = null; // the leak when nothing else was heard

  constructor(rate: number) {
    this.rate = rate; this.thin = Math.max(1, Math.round(rate / 12000)); this.hop = STEP * this.thin;
    const r = rate / this.thin;
    this.low = Math.ceil(70 / r * SIZE); this.bins = Math.floor(5000 / r * SIZE);
    this.late = Math.ceil(LATEST * r / STEP); this.size = this.late + WHOLE + 1;
    const make = () => Array.from({ length: this.size }, () => new Float64Array(this.bins * 2));
    this.X = make(); this.R = make(); this.on = new Uint32Array(this.size);
  }

  /** What the microphone hears now. Both are the latest LONG samples of the same moment; `now` in ms. */
  hears(mic: Float32Array, played: Float32Array, now: number): Heard {
    const { thin, hop, late, last } = this, most = LONG - SIZE * thin, about = Math.round((now - this.lastAt) / 1000 * this.rate / 128) * 128;
    const come = last ? since(last.mic, mic, about, most) : null, too = last && come !== null ? since(last.played, played, come, most) : null;
    (this.last ??= { mic: new Float32Array(LONG), played: new Float32Array(LONG) }).mic.set(mic); this.last.played.set(played); this.lastAt = now;
    if (come !== null && too !== null) { this.due += come; this.ahead += too - come; } else { this.have = this.ahead = 0; this.due = Math.floor(most / hop) * hop; }
    for (; this.due >= Math.max(0, -this.ahead); this.due -= hop) this.look(mic, LONG - this.due, played, LONG - this.due - this.ahead);
    let sound = false; // for as long as it can still arrive
    for (let i = Math.max(0, LONG - (SIZE * thin + late * hop)); i < LONG && !sound; i++) sound = Math.abs(played[i]!) > 1e-5;
    if (!sound) this.alone = null;
    const heard = sound ? this.judge(now - this.voiceAt < DOUBT) : 'voice';
    if (this.clear) this.voiceAt = now; else if (heard === 'leak') this.voiceAt = -Infinity;
    return heard;
  }
  private look(mic: Float32Array, micEnd: number, played: Float32Array, playedEnd: number) {
    const { thin, bins, re, im, on, size } = this, before = on[this.at]!, at = this.at = (this.at + 1) % size, X = this.X[at]!, R = this.R[at]!;
    let off = 0;
    for (let i = 0, a = micEnd - SIZE * thin, b = playedEnd - SIZE * thin; i < SIZE; i++) {
      let x = 0, r = 0;
      for (let k = 0; k < thin; k++) { x += mic[a++]!; r += played[b++] ?? 0; }
      if (!x) off++;
      re[i] = x / thin * window[i]!; im[i] = r / thin * window[i]!;
    }
    fft(re, im); // two real signals at once
    for (let k = 0; k < bins; k++) {
      const n = (SIZE - k) % SIZE, a = re[k]!, b = im[k]!, c = re[n]!, d = im[n]!;
      X[2 * k] = (a + c) / 2; X[2 * k + 1] = (b - d) / 2; R[2 * k] = (b + d) / 2; R[2 * k + 1] = (c - a) / 2;
    }
    on[at] = off > 8 ? 0 : before + 1; this.have = Math.min(size, this.have + 1);
  }

  private judge(lately: boolean): Heard {
    this.clear = false;
    const { late, size, have, hop, rate, low, bins } = this, ago = (S: Spectrum[]) => Array.from({ length: have }, (_, m) => S[(this.at - m + size) % size]!);
    const R = ago(this.R), X = ago(this.X); let M = 0;
    while (M < Math.min(WHOLE, have) && this.on[(this.at - M + size) % size]! * hop > WAKE * rate) M++;
    if (M < 4) return 'unsure';
    // Only the partials of the sample and what is loud in the microphone: the rest is the noise of the room.
    const at = (S: Spectrum, k: number) => S[2 * k]! ** 2 + S[2 * k + 1]! ** 2;
    const loud = (S: Spectrum[], part: number) => {
      const p = new Float64Array(bins);
      for (let m = 0; m < S.length; m += 2) for (let k = low; k < bins; k++) p[k]! += at(S[m]!, k);
      const least = part * p.reduce((a, b) => Math.max(a, b));
      return (k: number) => p[k]! > least;
    };
    const ours = loud(R, 0.01), theirs = loud(X.slice(0, M), 0.05), partials: number[] = [];
    for (let k = low; k < bins; k++) if (ours(k) || theirs(k)) partials.push(k);
    /** The part of Y left unexplained by the sample so many looks earlier, and all of it (in power). */
    const explain = (Y: Spectrum[], delay: number, gains?: Gains['of']) => {
      let left = 0, all = 0;
      for (const k of partials) {
        let a = 0, b = 0, yy = 0, rr = 0;
        for (let m = 0; m < M && m + delay < have; m++) {
          const y = Y[m]!, r = R[m + delay]!, p = y[2 * k]!, q = y[2 * k + 1]!, u = r[2 * k]!, v = r[2 * k + 1]!;
          a += p * u + q * v; b += q * u - p * v; yy += p * p + q * q; rr += u * u + v * v;
        }
        left += yy - (rr && (a * a + b * b) / rr); all += yy;
        if (rr) gains?.set(k, [a / rr, b / rr]);
      }
      return { left, all, part: all && Math.sqrt(left / all) };
    };
    let delay = 0, best = explain(X, 0);
    for (let j = 1; j <= Math.min(late, have - M); j++) { const e = explain(X, j); if (e.part < best.part) { best = e; delay = j; } }
    // An echo is as unlike the sample as the sample is unlike itself a moment later.
    const limit = LEAST + ECHO * explain(R, LATER).part, rest = Math.sqrt(best.left / M / POWER);
    const learn = () => { const of: Gains['of'] = new Map(); explain(X, delay, of); this.alone = { delay, of }; return 'leak' as const; };

    if (this.alone && this.asBefore(this.alone, partials, X, R) < limit) return best.part < 0.8 * limit && M >= FIRST ? learn() : 'leak';
    const levels = X.slice(0, M).map(x => partials.reduce((a, k) => a + at(x, k), 0));
    if (Math.max(...levels.slice(0, PAUSE)) < DIP * Math.max(...levels)) return 'leak';
    this.clear = best.part > limit && rest > FAINT;
    if (this.clear || lately && best.part > GOES_ON * limit && rest > GOES_ON * FAINT) return 'voice';
    const began = levels.findLastIndex(l => l > DIP * Math.max(...levels)); // looks ago: after a pause a sound is as new as after the start
    return M < FIRST || began < FIRST || lately ? 'unsure' : learn();
  }
  /** The unexplained part of the very latest, if the leak is still what it was alone: tells at once that the voice has stopped. */
  private asBefore({ delay, of }: Gains, partials: number[], X: Spectrum[], R: Spectrum[]) {
    let left = 0, all = 0;
    for (let m = 0; m < 3; m++) for (const k of partials) {
      const [a, b] = of.get(k) ?? [0, 0], r = R[m + delay], p = X[m]![2 * k]!, q = X[m]![2 * k + 1]!;
      if (r) { const u = r[2 * k]!, v = r[2 * k + 1]!; left += (p - a * u + b * v) ** 2 + (q - a * v - b * u) ** 2; all += p * p + q * q; }
    }
    return all ? Math.sqrt(left / all) : Infinity;
  }
}
