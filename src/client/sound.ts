// The sample the singer hears: a plain tone, a piano or a choir singing "a".
// One mp3 per sound holds a recording for every third semitone from C2 to C6: `at` is where it
// starts, `len` how long it lasts; choir recordings are seamless loops. Sources: sounds/LICENSE.txt.
import { Leak } from './leak.ts';

type Bank = { file: string; gain: number; attack: number; release: number; loop?: boolean; at: number[]; len: number[]; buffer?: AudioBuffer; loading?: boolean };
const SOUNDS: Record<string, Bank> = {
  piano: {
    file: '/sounds/piano.mp3', gain: 1.0, attack: 0.003, release: 0.12,
    at: [0.06, 9.14, 17.97, 26.55, 34.88, 42.96, 50.79, 58.37, 65.7, 72.78, 79.435, 85.665, 91.47, 96.85, 101.805, 106.335, 110.44],
    len: [9.0, 8.75, 8.5, 8.25, 8.0, 7.75, 7.5, 7.25, 7.0, 6.57499, 6.15, 5.72499, 5.3, 4.87499, 4.45, 4.02499, 3.6],
  },
  choir: {
    file: '/sounds/choir.mp3', gain: 0.751, attack: 0.12, release: 0.18, loop: true,
    at: [0.15, 4.1194, 7.9806, 11.578, 15.178, 18.8339, 22.4702, 26.0675, 29.6675, 33.3234, 36.9597, 40.7976, 44.3976, 48.0535, 51.9646, 55.8025, 59.4025],
    len: [3.66937, 3.56125, 3.29735, 3.3, 3.35594, 3.33626, 3.29735, 3.3, 3.35594, 3.33626, 3.53789, 3.3, 3.35594, 3.61107, 3.53789, 3.3, 3.30147],
  },
};
const TONE = { gain: 0.25, attack: 0.04, release: 0.08 };

// An iPhone with the ringer off also mutes a web page, unless the page says it plays media
// (WebKit bug 251532). A page that only plays gets no microphone, so recording has its own type.
let recording = false, asking = false;
// While recording the sample is played softer: its leak becomes quieter with it, the voice does not.
const SOFT = 0.3, volume = () => recording ? SOFT : 1;
function declare() {
  const session = (navigator as { audioSession?: { type: string } }).audioSession, type = recording ? 'play-and-record' : 'playback';
  if (session && session.type !== type) session.type = type;
}
/** To be called before the microphone is asked for (`asked`), when it is given and after it is let go. */
export function microphone(on: boolean, asked = false) { recording = on; asking = asked; declare(); for (const v of voices) v.soften(); }

let ctx: AudioContext | undefined, sent: AnalyserNode | undefined, chosen = 'tone';
export async function audio(): Promise<AudioContext> {
  declare();
  if (!ctx) {
    const c = ctx = new AudioContext();
    sent = c.createAnalyser(); sent.fftSize = Leak.length;
    c.addEventListener('statechange', () => {
      if (c.state === 'running') return;
      if (asking) c.resume().catch(() => {}); else hush(); // a phone turning the microphone on; a phone call
    });
  }
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

/** Loaded only when chosen; until then, or if loading fails, the tone plays. */
async function loadSound() {
  const bank = SOUNDS[chosen];
  if (!bank || bank.buffer || bank.loading) return;
  bank.loading = true;
  try {
    const r = await fetch(bank.file);
    if (r.ok) bank.buffer = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await r.arrayBuffer());
  } catch { /* the tone stays, the next press tries again */ }
  bank.loading = false;
}
export function chooseSound(name: string) { hush(); chosen = name; void loadSound(); }

// Only one sample is heard at a time: whatever starts one first silences everything sounding, queued or
// still waiting for the phone to allow sound (such a start sees that its turn has passed).
const CUT = 0.04, AHEAD = 0.015; // seconds: short but without a click; the page's clock may lag behind the sound
type Voice = { end(t?: number): void; cut(): void; soften(): void };
let voices: Voice[] = [], turn = 0, queue = 0, over: (() => void) | undefined;
export function hush(): number {
  for (const v of voices) v.cut();
  voices = []; press = null; queue = 0; turn++;
  finished();
  return turn;
}
function finished() { const tell = over; over = undefined; tell?.(); }
/** All that has been played lately, as the page sent it to the speakers; silence until the first sample. */
export function played(to: Float32Array<ArrayBuffer>) { if (sent) sent.getFloatTimeDomainData(to); }
/** Whether a sample is heard, queued or held. */
export const sounding = () => voices.length > 0 || press !== null || over !== undefined; // a piano fades before the end of a very long note
/** How many notes of a phrase or a song have not begun to sound yet. */
export const coming = () => queue;
/** Only the nearest notes are handed to the browser: a song has hundreds of them. */
const NEAR = 10, LOOK = 500; // s; ms
/** `rest`: silence after the note, s. `onNote` is told when each note begins to sound, `onEnd` once all is over or something else has silenced them. */
export async function playNotes(notes: { midi: number; len: number; rest?: number }[], onNote: (k: number) => void, onEnd: () => void) {
  const mine = hush(), starts: number[] = [];
  queue = notes.length; over = onEnd;
  try {
    const c = await audio();
    if (mine !== turn) return;
    let at = c.currentTime + 0.05, told = 0;
    const go = () => {
      if (mine !== turn) return;
      for (let n; (n = notes[starts.length]) && at < c.currentTime + NEAR;) {
        at = Math.max(at, c.currentTime); // the page was stuck: go on from here, do not catch up
        startVoice(c, n.midi, at, n.len).end(at + n.len);
        starts.push(at); at += n.len + (n.rest ?? 0) + 0.05; // a short gap for repeated notes
      }
      while (told < starts.length && starts[told]! <= c.currentTime) { queue = notes.length - 1 - told; onNote(told++); }
      if (told === notes.length && c.currentTime >= at) return finished();
      setTimeout(go, Math.max(5, Math.min(LOOK, ((starts[told] ?? at) - c.currentTime) * 1000)));
    };
    go();
  } catch { if (mine === turn) hush(); /* sound is not available now */ }
}

/** Starts a note; end(t) makes it fade out so that it is silent at t (or as soon as the fade allows).
    A note of `len` too short for its rise and fall has both of them shortened, or it would not be heard at all. */
function startVoice(c: AudioContext, midi: number, at: number, len: number): Voice {
  const bank = SOUNDS[chosen], sampled = bank?.buffer, gain = c.createGain(), soft = c.createGain(), out = c.createGain();
  const { gain: level, ...slow } = sampled ? bank : TONE, part = Math.min(1, len / (slow.attack + slow.release)), attack = slow.attack * part, release = slow.release * part;
  let src: AudioBufferSourceNode | OscillatorNode, endAt = Infinity;
  if (bank && sampled) {
    const k = Math.max(0, Math.min(bank.at.length - 1, Math.round((midi - 36) / 3))), from = bank.at[k]!, whole = bank.len[k]!;
    const s = src = c.createBufferSource();
    s.buffer = sampled;
    s.playbackRate.value = Math.pow(2, (midi - 36 - 3 * k) / 12);
    if (bank.loop) { s.loop = true; s.loopStart = from; s.loopEnd = from + whole; s.start(at, from); } else s.start(at, from, whole);
  } else {
    void loadSound();
    const s = src = c.createOscillator();
    s.type = 'triangle'; s.frequency.value = 440 * Math.pow(2, (midi - 69) / 12);
    s.start(at);
  }
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + attack);
  soft.gain.value = volume();
  src.connect(gain).connect(soft).connect(out).connect(c.destination); out.connect(sent!);
  const levelAt = (t: number) => level * Math.max(0, Math.min(1, (t - at) / attack, (endAt - t) / release));
  const voice: Voice = {
    // Fades apart from the note's own rise and fall, which may be under way.
    cut() {
      if (c.state !== 'running') return out.disconnect();
      const from = c.currentTime + AHEAD;
      out.gain.setValueAtTime(1, from); out.gain.linearRampToValueAtTime(0, from + CUT);
      src.stop(from + CUT + 0.05);
    },
    soften() { soft.gain.setTargetAtTime(volume(), c.currentTime, 0.04); },
    end(t = 0) {
      if (c.state !== 'running') out.disconnect(); // interrupted: do not come back later
      const from = Math.max(c.currentTime, t - release), v = levelAt(from);
      if (from >= endAt) return;
      gain.gain.cancelScheduledValues(from);
      gain.gain.setValueAtTime(v, from);
      endAt = from + release * Math.max(v / level, 0.1);
      gain.gain.linearRampToValueAtTime(0, endAt);
      src.stop(endAt + 0.05);
    },
  };
  voices.push(voice);
  src.onended = () => { voices = voices.filter(v => v !== voice); };
  return voice;
}

// The note button sounds while it is held; a short press plays the usual sample.
const SHORT_PRESS = 250;
type Press = { id: number | string; since: number; len: number; at: number; lifted?: boolean; voice?: Voice };
let press: Press | null = null;
/** `onHold` is told once a press has become a long one. */
export function holdButton(el: HTMLElement, note: () => { midi: number; len: number }, onHold?: () => void) {
  const start = async (id: Press['id']) => {
    const mine = hush(), { midi, len } = note(), p: Press = press = { id, since: performance.now(), len, at: 0 };
    if (onHold) setTimeout(() => { if (press === p) onHold(); }, SHORT_PRESS);
    try {
      const c = await audio(); // the very first touch may wait here: phones allow sound only once the finger is lifted
      if (mine !== turn) return;
      p.at = c.currentTime;
      p.voice = startVoice(c, midi, p.at, len);
      if (p.lifted) p.voice.end(p.at + len);
    } catch { /* sound is not available now */ }
  };
  const lift = (id: Press['id']) => {
    if (press?.id !== id) return;
    const p = press;
    press = null; p.lifted = true;
    if (!p.voice) audio().catch(() => {});
    else p.voice.end(performance.now() - p.since < SHORT_PRESS ? p.at + p.len : 0);
  };
  const cutPress = () => { if (press) hush(); }, cutPointer = (e: PointerEvent) => { if (press?.id === e.pointerId) hush(); };
  const playKey = (e: KeyboardEvent) => e.key === ' ' || e.key === 'Enter';
  el.addEventListener('pointerdown', e => {
    if (e.button) return;
    const at = e.target as HTMLElement;
    if (at.hasPointerCapture(e.pointerId)) at.releasePointerCapture(e.pointerId); // to notice the finger leaving
    void start(e.pointerId);
  });
  el.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  el.addEventListener('contextmenu', e => e.preventDefault());
  el.addEventListener('pointerleave', cutPointer);
  addEventListener('pointerup', e => lift(e.pointerId), true);
  addEventListener('pointercancel', cutPointer, true);
  el.addEventListener('keydown', e => { if (playKey(e)) { e.preventDefault(); if (!e.repeat) void start('key'); } });
  el.addEventListener('keyup', e => { if (playKey(e)) { e.preventDefault(); lift('key'); } });
  el.addEventListener('click', e => { if (!e.detail) { void start('click'); lift('click'); } }); // screen readers
  el.addEventListener('blur', cutPress);
  addEventListener('blur', cutPress);
  addEventListener('pagehide', hush);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hush(); });
  // Any earlier tap on the page already allows sound, so that the first long press is heard at once.
  addEventListener('pointerup', () => { audio().catch(() => {}); }, { once: true });
}
