// A recorded voice in place of the microphone.
import { writeFileSync } from 'node:fs';

const rate = 48000;

/** Sung C4 D4 E4 F4 E4 D4 with short breaths, looped by the browser as the microphone; `notes` and `tail` make it a few notes and then silence, s. */
export function wav(file: string, notes = 7, tail = 0, seq = [60, 62, 64, 65, 65, 64, 62], sing = 0.85): string {
  const out: number[] = [];
  for (const m of seq.slice(0, notes)) {
    const f = 440 * 2 ** ((m - 69) / 12), n = rate * sing;
    for (let i = 0; i < n; i++) { const t = i / rate, env = Math.min(1, i / 2000, (n - i) / 2000); out.push(env * (0.3 * Math.sin(2 * Math.PI * f * t) + 0.15 * Math.sin(4 * Math.PI * f * t) + 0.08 * Math.sin(6 * Math.PI * f * t))); }
    for (let i = 0; i < rate * 0.2; i++) out.push(0);
  }
  for (let i = 0; i < rate * tail; i++) out.push(0);
  return write(file, out);
}
/** A less even voice: every note with its length, the silence after it and its deviation in cents over time. */
export type Sung = { midi: number; len: number; gap: number; off?: (t: number) => number };
export function voice(file: string, notes: Sung[], tail = 60): string {
  const out: number[] = [];
  let phase = 0;
  for (const { midi, len, gap, off = () => 0 } of notes) {
    const n = Math.round(rate * len);
    for (let i = 0; i < n; i++) {
      phase += 2 * Math.PI * 440 * 2 ** ((midi - 69 + off(i / rate) / 100) / 12) / rate;
      const env = Math.min(1, i / 1500, gap ? (n - i) / 2500 : 1);
      out.push(env * (0.3 * Math.sin(phase) + 0.15 * Math.sin(2 * phase) + 0.08 * Math.sin(3 * phase)));
    }
    for (let i = 0; i < rate * gap; i++) out.push(0);
  }
  for (let i = 0; i < rate * tail; i++) out.push(0);
  return write(file, out);
}
function write(file: string, out: number[]): string {
  const b = Buffer.alloc(44 + out.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + out.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(out.length * 2, 40);
  out.forEach((v, i) => b.writeInt16LE(Math.round(v * 32000), 44 + i * 2));
  writeFileSync(file, b); return file;
}
/** WebKit has no fake microphone, so the same recording is played into a media stream inside the page. */
export function fakeMicrophone(data: string) {
  const get = async () => {
    const c = new AudioContext(), src = c.createBufferSource(), to = c.createMediaStreamDestination();
    await c.resume();
    src.buffer = await c.decodeAudioData(Uint8Array.from(atob(data), x => x.charCodeAt(0)).buffer); src.loop = true; src.connect(to); src.start();
    return to.stream;
  };
  Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: get, enumerateDevices: async () => [], addEventListener() {} } });
}
