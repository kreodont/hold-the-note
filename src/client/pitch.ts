// YIN pitch detector (de Cheveigné & Kawahara 2002) for live singing; null when unvoiced.
// An 85 ms window reaches about 50 Hz and copes with voices whose fundamental is weaker than
// the overtones.
export function detectPitch(data: Float32Array, rate: number): number | null {
  let rms = 0;
  for (const v of data) rms += v * v;
  if (Math.sqrt(rms / data.length) < 0.003) return null;
  const half = Math.floor(data.length / 2), minLag = Math.floor(rate / 1100), maxLag = Math.min(half - 1, Math.floor(rate / 50));
  const d = new Float32Array(maxLag + 2);
  for (let lag = 1; lag <= maxLag + 1; lag++) {
    let s = 0;
    for (let i = 0; i < half; i++) { const x = data[i]! - data[i + lag]!; s += x * x; }
    d[lag] = s;
  }
  // Cumulative mean normalised difference.
  const cmnd = new Float32Array(maxLag + 2); cmnd[0] = 1;
  let run = 0;
  for (let lag = 1; lag <= maxLag + 1; lag++) { run += d[lag]!; cmnd[lag] = run ? d[lag]! * lag / run : 1; }
  let lag = -1;
  for (let t = Math.max(2, minLag); t <= maxLag; t++) {
    if (cmnd[t]! < 0.15) { while (t + 1 <= maxLag && cmnd[t + 1]! < cmnd[t]!) t++; lag = t; break; }
  }
  if (lag < 0) {
    // No dip under the threshold: take the global minimum if it is still clearly periodic.
    let best = Math.max(2, minLag);
    for (let t = best; t <= maxLag; t++) if (cmnd[t]! < cmnd[best]!) best = t;
    if (cmnd[best]! > 0.35) return null;
    lag = best;
  }
  const a = cmnd[lag - 1]!, b = cmnd[lag]!, c = cmnd[lag + 1]!;
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  return rate / (lag + (Math.abs(shift) < 1 ? shift : 0));
}
