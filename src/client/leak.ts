// Tells a voice from our own sample that has leaked from the headphones into the microphone. We know what
// is being played, so the microphone is compared with it: a leak is the same sound, later and quieter. How
// much quieter is learned for each part of the spectrum; whatever is clearly louder than that is a voice,
// also one singing the very note of the sample.
const LONG = 32768, STEP = 128, SIZE = 1024; // samples: of the page's sound; the last two of one thinned out to about 12 kHz
const FRAME = 4096; // what detectPitch looks at
const LATEST = 0.35; // s, the longest way out through the headphones and back through the microphone
const MARGIN = 1.5 ** 2; // louder than expected by more than this is not a leak (here and below: in power)
const FAINT = 0.003; // as in detectPitch
const GUESS = 0.3 ** 2; // how loud a leak may be until it has been heard
const SAME = 0.18; // nothing but a leak follows the sample so closely: a voice on the same note wanders
const BANDS = 20, bandOf = (hz: number) => Math.min(BANDS - 1, Math.max(0, Math.floor(3 * Math.log2(hz / 60))));

const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE));
const cos = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos(2 * Math.PI * i / SIZE)), sin = Float64Array.from({ length: SIZE / 2 }, (_, i) => -Math.sin(2 * Math.PI * i / SIZE));
const POWER = SIZE * window.reduce((a, w) => a + w * w, 0) / 2; // of the spectrum of a signal with rms 1

function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < SIZE; i++) {
    let bit = SIZE >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j]!, re[i]!]; [im[i], im[j]] = [im[j]!, im[i]!]; }
  }
  for (let len = 2; len <= SIZE; len *= 2) for (let i = 0; i < SIZE; i += len) for (let k = 0; k < len / 2; k++) {
    const c = cos[k * SIZE / len]!, s = sin[k * SIZE / len]!, a = i + k, b = a + len / 2, x = re[b]! * c - im[b]! * s, y = re[b]! * s + im[b]! * c;
    re[b] = re[a]! - x; im[b] = im[a]! - y; re[a]! += x; im[a]! += y;
  }
}

export class Leak {
  static readonly length = LONG;
  private thin: number; private bins: number; private count: number; private late: number; private band: Uint8Array; private lowest: number;
  private gain = new Float64Array(BANDS).fill(GUESS); private known = new Uint8Array(BANDS); // power, by parts of the spectrum
  private loud = new Float64Array(BANDS); private tested = 0; private streak = 0; private aloneSince: number | null = null;
  private re = new Float64Array(SIZE); private im = new Float64Array(SIZE);
  private X: Float64Array[]; private R: Float64Array[]; // spectra of the microphone and of the sample, the latest first

  constructor(rate: number) {
    this.thin = Math.max(1, Math.round(rate / 12000));
    const r = rate / this.thin;
    this.count = Math.floor((LONG / this.thin - SIZE) / STEP) + 1;
    this.late = Math.min(Math.ceil(LATEST * r / STEP), Math.max(0, this.count - 12));
    this.bins = Math.floor(5000 / r * SIZE); this.lowest = Math.ceil(70 / r * SIZE);
    this.band = Uint8Array.from({ length: this.bins }, (_, k) => bandOf(k * r / SIZE));
    const make = () => Array.from({ length: this.count }, () => new Float64Array(this.bins * 2));
    this.X = make(); this.R = make();
  }
  private look(mic: Float32Array, played: Float32Array, m: number) {
    const { thin, bins, re, im } = this, from = LONG - (SIZE + m * STEP) * thin, X = this.X[m]!, R = this.R[m]!;
    for (let i = 0; i < SIZE; i++) {
      let x = 0, r = 0;
      for (let k = 0, at = from + i * thin; k < thin; k++, at++) { x += mic[at]!; r += played[at]!; }
      re[i] = x / thin * window[i]!; im[i] = r / thin * window[i]!;
    }
    fft(re, im); // two real signals at once
    for (let k = 0; k < bins; k++) {
      const n = (SIZE - k) % SIZE, a = re[k]!, b = im[k]!, c = re[n]!, d = im[n]!;
      X[2 * k] = (a + c) / 2; X[2 * k + 1] = (b - d) / 2; R[2 * k] = (b + d) / 2; R[2 * k + 1] = (c - a) / 2;
    }
  }
  private power(S: Float64Array) {
    const p = new Float64Array(BANDS);
    for (let k = this.lowest; k < this.bins; k++) p[this.band[k]!]! += S[2 * k]! ** 2 + S[2 * k + 1]! ** 2;
    return p;
  }

  /** Whether all that the microphone hears now is the sample. Both are the latest LONG samples of the same moment. */
  only(mic: Float32Array, played: Float32Array, now: number): boolean {
    const { thin, count, late, gain } = this;
    let sound = false; // for as long as it can still arrive
    for (let i = Math.max(0, LONG - FRAME - late * STEP * thin); i < LONG && !sound; i++) sound = Math.abs(played[i]!) > 1e-5;
    if (!sound) { this.aloneSince = null; return false; }
    let begun = 0; while (begun < LONG && !mic[begun]) begun++; // the microphone may have been turned on only just now
    if (count - late < 12) return false; // a sound card with a very high rate: too little is remembered
    const M = Math.min(count - late, Math.floor(((LONG - begun) / thin - SIZE) / STEP) + 1);
    if (M < 1) return true;

    if (now - this.tested >= 60) {
      this.tested = now; this.loud.fill(0);
      for (let m = 0; m < M + late; m++) this.look(mic, played, m);
      for (let m = 0; m <= late; m++) this.louder(m);
      // From where something is heard at all: microphones wake up slowly, and a voice comes out of silence.
      const level = (m: number) => this.power(this.X[m]!).reduce((a, p) => a + p, 0), enough = level(0) / 20;
      let since = 1; while (since < M && level(since) >= enough) since++;
      this.compare(since, now);
    } else { this.look(mic, played, 0); this.louder(0); }
    // The latest look against the loudest of what could be arriving now.
    const heard = this.power(this.X[0]!), may = this.loud;
    let over = 0, expected = 0;
    for (let b = 0; b < BANDS; b++) { over += Math.max(0, heard[b]! - MARGIN * gain[b]! * may[b]!); expected += gain[b]! * may[b]!; }
    const alone = over / POWER < Math.max((FAINT * 0.7) ** 2, 0.09 * expected / POWER);
    if (!alone) this.aloneSince = null; else this.aloneSince ??= now;
    return alone;
  }
  private louder(m: number) { this.power(this.R[m]!).forEach((p, b) => { this.loud[b] = Math.max(this.loud[b]!, p); }); }

  /** Looks for the delay at which the sample explains the microphone best, over the whole time remembered. */
  private compare(M: number, now: number) {
    const { X, R, bins, band, late, lowest, gain } = this;
    let best = Infinity, all = 0, same = new Float64Array(BANDS), heard = new Float64Array(BANDS), out = new Float64Array(BANDS);
    for (let j = 0; j <= late; j++) {
      const c = new Float64Array(BANDS), h = new Float64Array(BANDS), o = new Float64Array(BANDS);
      let left = 0, sum = 0;
      for (let k = lowest; k < bins; k++) {
        let xr = 0, xi = 0, xx = 0, rr = 0;
        for (let m = 0; m < M; m += 2) {
          const x = X[m]!, r = R[m + j]!, a = x[2 * k]!, b = x[2 * k + 1]!, p = r[2 * k]!, q = r[2 * k + 1]!;
          xr += a * p + b * q; xi += b * p - a * q; xx += a * a + b * b; rr += p * p + q * q;
        }
        const e = rr ? (xr * xr + xi * xi) / rr : 0;
        left += xx - e; sum += xx; c[band[k]!]! += e; h[band[k]!]! += xx; o[band[k]!]! += rr;
      }
      if (left < best) { best = left; all = sum; same = c; heard = h; out = o; }
    }
    const n = Math.ceil(M / 2) * POWER, left = Math.sqrt(best / n), whole = Math.sqrt(all / n), most = Math.max(...out);
    if (M < 12) { this.streak = 0; return; }
    const leak = left < Math.max(0.0015, SAME * whole), other = left > Math.max(FAINT * 0.7, 0.4 * whole);
    this.streak = leak ? this.streak + 1 : 0;
    const quiet = this.aloneSince !== null && now - this.aloneSince > 250;
    for (let b = 0; b < BANDS; b++) if (out[b]! > 1e-4 * most) {
      if (this.streak >= 3) { gain[b] = same[b]! / out[b]!; this.known[b] = 1; }
      // A voice where only the sample was expected, or before anything is known: the leak is no more than what
      // the two have in common. Not lower than half of what is heard: a real leak may be hiding under the voice.
      else if (other && (quiet || !this.known[b])) gain[b] = Math.min(gain[b]!, Math.max(same[b]! - (heard[b]! - same[b]!) * SIZE / STEP / M, heard[b]! / MARGIN / 4) / out[b]!);
    }
  }
}
