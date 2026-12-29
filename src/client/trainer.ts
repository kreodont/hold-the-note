// The trainer itself: look and behaviour are those of the original single-page version.
import { chipText, formatSong, latin, pace, phraseText, type Song } from '../shared/song.ts';
import { nameOf, neighbours } from './names.ts';
import { Leak } from './leak.ts';
import { detectPitch } from './pitch.ts';
import { Quiet } from './quiet.ts';
import { audio, chooseSound, coming, holdButton, hush, microphone, played, playNotes, sounding } from './sound.ts';
import { $ as byId } from './ui.ts';

const $ = (id: string) => byId<any>(id);
// Russian names spell the octave out: "Ля♯ 3" reads as the third octave, while A#3 is the small one.
const OCTAVES: Record<number, string> = { 1: 'контроктавы', 2: 'большой', 3: 'малой', 4: 'первой', 5: 'второй', 6: 'третьей' };
const midiFreq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const ruName = (m: number) => `${nameOf(m)} ${OCTAVES[Math.floor(m / 12) - 1] || ''}`.trim();
const fmt = (x: number, d = 1) => x.toFixed(d).replace('.', ',');

export type Choice = { id: string; shelf: string; song: Song };
type Row = { section: string; text: string; notes: number[]; beats: number[]; syl: string[] };
type Sample = { t: number; cents: number | null; dt: number; /** not known yet whether it is a voice */ maybe?: number };

let choices: Choice[] = [], PHRASES: Row[] = [], current: Choice;
/** The lengths of the notes as they are chosen now. */
const timing = () => pace(current.song, +$('pace').value);
const tol = () => +$('tol').value;
const shift = () => +$('shift').value;
const songKey = (key: string) => `${key}-${current.id}`;
let mode = 'song', phraseIdx = 0, noteIdx = 0, noteStartedAt: number | null = null;
let phraseLog: (number | null | undefined)[] = [] /* null: missed, undefined: only listened to */, advanceTimer: ReturnType<typeof setTimeout> | undefined;
const songNote = () => PHRASES[phraseIdx]!.notes[noteIdx];
const target = () => mode === 'song' ? (songNote() ?? PHRASES[phraseIdx]!.notes.at(-1)!) + shift() : +$('note').value;

/** A note still being drawn out: until the voice leaves it for the next one, it is measured by its own pitch. It has
    been counted, unless `owed`: a voice is always a little behind the sample, which has gone on to the next note,
    so the one begun in time may still be held for as long as it needs. */
let tail: { midi: number; since: number | null; owed?: { note: number; from: number; hold: number } } | null = null;
function dropTail() {
  const missed = tail?.owed;
  tail = null;
  if (missed) renderPhrase();
}

/** The library changed. Singing goes on undisturbed unless the current song itself is different. */
export function setSongs(list: Choice[]) {
  choices = list;
  const sel = $('song') as HTMLSelectElement;
  sel.replaceChildren();
  for (const shelf of new Set(list.map(c => c.shelf))) {
    const group = document.createElement('optgroup');
    group.label = shelf;
    for (const c of list) if (c.shelf === shelf) group.append(new Option(c.song.title, c.id));
    sel.append(group);
  }
  const wanted = current?.id ?? localStorage.getItem('sustain-song'), next = list.find(c => c.id === wanted);
  if (current && next && formatSong(next.song) === formatSong(current.song)) { current = next; sel.value = next.id; return; }
  selectSong(next?.id ?? list[0]!.id, !!next || !wanted);
  if (mode === 'song') loadPhrase(phraseIdx);
}
function selectSong(id: string, remember = true) {
  hush();
  current = choices.find(c => c.id === id) ?? choices[0]!;
  $('song').value = current.id;
  if (remember) localStorage.setItem('sustain-song', current.id);
  PHRASES = current.song.sections.flatMap(s => s.phrases.map(p => ({
    section: s.name, text: phraseText(p), notes: p.notes.map(n => n.midi), beats: p.notes.map(n => n.beats), syl: p.notes.map(n => chipText(n.syllable)),
  })));
  $('phrase').replaceChildren();
  let group: HTMLOptGroupElement | null = null;
  for (const [n, p] of PHRASES.entries()) {
    if (group?.label !== p.section) { group = document.createElement('optgroup'); group.label = p.section; $('phrase').append(group); }
    group.append(new Option(`${n + 1}. ${p.text || p.notes.map(latin).join(' ')}`, String(n)));
  }
  $('shift').value = localStorage.getItem(songKey('sustain-shift')) ?? current.song.shift;
  phraseIdx = Math.min(PHRASES.length - 1, Number(localStorage.getItem(songKey('sustain-phrase'))) || 0);
}
export function singSong(id: string) {
  if (!choices.some(c => c.id === id)) return false;
  selectSong(id); setMode('song');
  return true;
}

function setMode(m: string) {
  if (m !== mode) { hush(); say(''); }
  mode = m; localStorage.setItem('sustain-mode', m);
  $('modeNote').classList.toggle('on', m === 'note'); $('modeSong').classList.toggle('on', m === 'song');
  document.querySelectorAll<HTMLElement>('[data-mode]').forEach(el => { el.hidden = el.dataset.mode !== m; });
  if (m === 'song') { loadPhrase(phraseIdx); fitPhrase(); } else showPlace();
}
/** A message about the phrase. On a small screen it takes the place of the title, so nothing moves. */
function say(text: string) {
  $('songMsg').textContent = $('songNote').textContent = text;
  $('songTitle').classList.toggle('said', !!text);
}
/** The line above the choice names what is chosen, and folds or unfolds the choice itself. */
function showPlace() {
  const song = mode === 'song', folded = $('choose').hidden;
  $('songPart').textContent = song ? `${current.song.title} · ${PHRASES[phraseIdx]!.section}` : folded ? `Нота: ${$('note').selectedOptions[0].text}` : 'Свернуть';
  $('songPlace').textContent = song ? ` · фраза ${phraseIdx + 1} из ${PHRASES.length}` : '';
  showScale();
}
/** Under the coloured scale: the note measured now and the keys a semitone away, where the scale ends. */
let scaled = -1;
function showScale() {
  const m = tail?.midi ?? target();
  if (m === scaled) return;
  scaled = m;
  [$('scaleBelow').textContent, $('scaleAbove').textContent] = neighbours(m);
  $('scaleNote').textContent = nameOf(m);
}
function fold(yes: boolean) {
  $('choose').hidden = yes; $('songTitle').setAttribute('aria-expanded', String(!yes));
  showPlace();
  if (mode === 'song') fitPhrase();
}
/** `on`: the song has come to this phrase by itself and goes on sounding. */
function loadPhrase(n: number, on = false) {
  clearTimeout(advanceTimer);
  n = Math.max(0, Math.min(PHRASES.length - 1, n));
  if (n !== phraseIdx && !on) hush(); // the same phrase from the start may be sung along with its sample
  phraseIdx = n;
  localStorage.setItem(songKey('sustain-phrase'), String(phraseIdx));
  $('phrase').value = phraseIdx;
  noteIdx = 0; phraseLog = []; holdStart = null; noteStartedAt = null; tail = null;
  say('');
  renderPhrase();
}
function renderPhrase() {
  const p = PHRASES[phraseIdx]!;
  showPlace();
  $('lyric').textContent = p.text; $('lyric').hidden = !p.text;
  // Chips are rebuilt only for another phrase or key, so a tap or keyboard focus survives a note change.
  const labels = p.notes.map(m => latin(m + shift())), key = JSON.stringify([current.id, phraseIdx, labels, p.syl]);
  const fresh = $('chips').dataset.key !== key;
  if (fresh) {
    $('chips').dataset.key = key;
    $('chips').replaceChildren(...labels.map((label, k) => {
      const el = document.createElement('button'), syl = document.createElement('span'), nt = document.createElement('span');
      el.type = 'button'; el.onclick = () => { led = false; stopSong(); say(''); jumpTo(k); };
      syl.className = 'syl'; syl.textContent = p.syl[k]!;
      nt.className = 'nt'; nt.textContent = label;
      el.append(syl, nt);
      return el;
    }));
  }
  [...$('chips').children].forEach((el: Element, k) => {
    el.className = 'chip' + (k < noteIdx ? (k === tail?.owed?.note ? '' : phraseLog[k] === null ? ' skip' : phraseLog[k] === undefined ? '' : ' done') : k === noteIdx ? ' now' : '');
    if (k === noteIdx) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  });
  if (fresh) fitPhrase(); else showCurrent();
}
/** Packs a phrase that does not fit tighter, step by step; if even that is not enough, the syllables scroll. */
function fitPhrase() {
  const box = $('chips') as HTMLElement, panel = $('songPanel') as HTMLElement;
  panel.classList.remove('packed', 'tight');
  for (const step of ['packed', 'tight']) if (box.scrollHeight > box.clientHeight + 1) panel.classList.add(step);
  showCurrent();
}
function showCurrent() {
  const box = $('chips') as HTMLElement, el = box.children[Math.min(noteIdx, box.children.length - 1)];
  if (!el || box.scrollHeight <= box.clientHeight + 1) return;
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  // A row of what comes next stays in sight where there is room for it.
  const spare = Math.max(3, Math.min(a.height + 7, b.height - a.height - 3));
  if (a.top < b.top + 3) box.scrollTop += a.top - b.top - 3; else if (a.bottom > b.bottom - spare) box.scrollTop += a.bottom - b.bottom + spare;
}
/** A tap on a syllable: the phrase goes on from it, what was passed over does not count. */
function jumpTo(k: number) {
  clearTimeout(advanceTimer);
  while (phraseLog.length < k) phraseLog.push(led && !recording ? undefined : null);
  phraseLog.length = noteIdx = k;
  holdStart = null; noteStartedAt = null; tail = null;
  renderPhrase();
}

/** The sample of a phrase or of the whole song sounds. It leads: the screen goes after it, and the note to sing is
    the one that sounds now, what was missed does not count. Without a microphone the syllables are only listened to. */
let sample: 'phrase' | 'song' | null = null;
let led = false; // until the singer picks another place
function follow(k: number) {
  if (!led) return;
  if (!recording) { if (noteIdx !== k) jumpTo(k); return; }
  if (noteIdx > k) return;
  if (noteIdx < k) {
    const late = tail ?? (holdStart !== null && noteIdx === k - 1 ? { midi: target(), since: holdStart, owed: { note: noteIdx, from: countFrom, hold: toHold() } } : null);
    jumpTo(k); tail = late;
    if (late?.owed) renderPhrase();
  }
  holdStart = null;
}
const stopSong = () => { if (sample === 'song') hush(); };
function showSample(now: typeof sample) {
  sample = now; led = !!now;
  $('playSong').textContent = now === 'song' ? '■ Песня' : '▶ Песня';
  $('playSong').classList.toggle('playing', now === 'song');
}
function playSample(what: 'phrase' | 'song', notes: Parameters<typeof playNotes>[0], onNote: (k: number) => void) {
  void startRecording('sample'); // before the first note: an iPhone changes its audio session now, not in the middle of the sample
  void playNotes(notes, onNote, () => showSample(null));
  showSample(what);
}
function playPhrase() {
  const p = PHRASES[phraseIdx]!, { note } = timing();
  loadPhrase(phraseIdx); // the sample begins with the first note, so does the singer
  playSample('phrase', p.notes.map((m, k) => ({ midi: m + shift(), ...note(p.beats[k]!) })), follow);
}
function playSong() {
  if (sample === 'song') return hush();
  const { note, breath } = timing();
  const all = PHRASES.flatMap((p, n) => p.notes.map((m, k) => ({ n, k, midi: m + shift(), ...note(p.beats[k]!) })));
  for (const [i, x] of all.entries()) if (all[i + 1] && all[i + 1]!.n !== x.n) x.rest += breath;
  loadPhrase(0);
  playSample('song', all, i => {
    const { n, k } = all[i]!;
    if (n !== phraseIdx) { const late = tail; loadPhrase(n, true); tail = late && { midi: late.midi, since: late.since }; }
    follow(k);
  });
}

/** A held note goes straight on into the next syllable of the same pitch, whose own time begins now; the sample
    sets the pace while it leads. */
function carryOn(t: number) {
  const left = PHRASES[phraseIdx]!.notes.length - noteIdx;
  const later = sample === 'song' ? PHRASES.slice(phraseIdx + 1).reduce((a, p) => a + p.notes.length, 0) : 0;
  if (!left || tail?.midi !== target() || tail.owed || (led && coming() >= left + later)) return;
  holdStart = tail.since; countFrom = t; tail = null;
}

const toHold = () => timing().hold(PHRASES[phraseIdx]!.beats[noteIdx]!);
// A sung note counts once it stays in the corridor for most of its length, every syllable for its own.
function noteDone(skipped: boolean) {
  const p = PHRASES[phraseIdx]!;
  tail = skipped ? null : { midi: target(), since: holdStart };
  phraseLog[noteIdx] = skipped ? null : (lastTs! - noteStartedAt!) / 1000;
  noteIdx++; holdStart = null; noteStartedAt = lastTs;
  carryOn((lastTs! - startedAt) / 1000);
  renderPhrase();
  if (noteIdx < p.notes.length) return;
  const more = phraseIdx + 1 < PHRASES.length;
  if (sample === 'song' && more) return; // the song itself opens the next one
  const hit = phraseLog.filter(x => typeof x === 'number'), secs = hit.reduce((a, x) => a + x, 0);
  say(`Фраза спета: ${hit.length} из ${p.notes.length} нот, ${fmt(secs)} с.` + (more ? ' Дальше следующая.' : ' Это конец выписанной части.'));
  if (more) advanceTimer = setTimeout(() => { const last = tail; loadPhrase(phraseIdx + 1); tail = last; }, 1800);
}

let rate = 0, analyser: AnalyserNode, stream: MediaStream | undefined, buf: Float32Array<ArrayBuffer>, sent: Float32Array<ArrayBuffer>, leak: Leak, raf = 0, startedAt = 0;
let samples: Sample[] = [], lastTs: number | null = null, holdStart: number | null = null, countFrom = 0 /* what was held before belongs to the previous syllable */, best = 0, voiced = false;

async function listMics() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  const saved = localStorage.getItem('sustain-mic') || '';
  const mics = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audioinput' && d.deviceId !== 'default');
  const sel = $('mic') as HTMLSelectElement;
  sel.length = 1;
  mics.forEach((d, n) => sel.add(new Option(d.label || `Микрофон ${n + 1} (название появится после первого запуска)`, d.deviceId)));
  sel.value = [...sel.options].some(o => o.value === saved) ? saved : '';
}
const showPace = () => { $('paceVal').textContent = $('pace').value + '%'; };
function updateZone() {
  $('tolVal').textContent = tol();
  const w = tol() / 200 * 100;
  Object.assign($('zone').style, { left: (50 - w) + '%', width: (2 * w) + '%' });
}

function centsOff(freq: number, midi: number) {
  // By default compare with the target in the nearest octave; "Точная октава" turns that off.
  let cents = 1200 * Math.log2(freq / midiFreq(midi));
  if (!$('exactOct').checked) cents -= 1200 * Math.round(cents / 1200);
  return cents;
}
function tick(ts: number) {
  analyser.getFloatTimeDomainData(buf); played(sent);
  const heard = leak.hears(buf, sent, performance.now()), sure = heard === 'voice'; // our own sample is not a voice
  const f = heard === 'leak' ? null : detectPitch(buf.subarray(-4096), rate);
  const t = (ts - startedAt) / 1000, dt = lastTs ? (ts - lastTs) / 1000 : 0;
  lastTs = ts;
  quiet.heard(sure && !!f, performance.now());
  carryOn(t);
  if (f) {
    const m = 69 + 12 * Math.log2(f / 440), next = centsOff(f, target()), r = Math.round(m);
    const drawn = tail ? centsOff(f, tail.midi) : Infinity;
    if (Math.abs(drawn) > Math.abs(next)) dropTail();
    const cents = tail ? drawn : next;
    if (sure) {
      voiced = true;
      // It was a voice all along: the time before it was certain counts too.
      for (let i = samples.length - 1; i >= 0 && samples[i]!.maybe !== undefined; i--) { samples[i]!.cents = samples[i]!.maybe!; delete samples[i]!.maybe; }
      samples.push({ t, cents, dt });
      $('sung').textContent = latin(r);
      $('sungName').textContent = ruName(r);
      $('cents').textContent = (cents > 0 ? '+' : '') + Math.round(cents);
      $('cents').style.color = Math.abs(cents) <= tol() ? 'var(--ok)' : Math.abs(cents) <= 2 * tol() ? 'var(--warn)' : 'var(--bad)';
      const mark = $('mark'); mark.style.display = 'block';
      mark.style.left = (50 + Math.max(-100, Math.min(100, cents)) / 2) + '%';
    } else { samples.push({ t, cents: null, dt, maybe: cents }); if (!voiced) showNothing(); } // a moment of doubt does not flicker
    if (tail) { if (Math.abs(cents) > tol()) tail.since = null; else tail.since ??= t; }
    else if (Math.abs(cents) > tol()) holdStart = null;
    else holdStart ??= t;
  } else {
    samples.push({ t, cents: null, dt });
    showNothing(); voiced = false;
    holdStart = null; dropTail();
  }
  showScale();
  const since = tail ? tail.since : holdStart, hold = since === null || !voiced ? 0 : t - since;
  if (mode === 'song' && noteIdx < PHRASES[phraseIdx]!.notes.length) {
    noteStartedAt = noteStartedAt ?? ts;
    const owed = tail?.owed;
    if (sure && owed && tail!.since !== null && t - Math.max(tail!.since, owed.from) >= owed.hold) {
      phraseLog[owed.note] = owed.hold; delete tail!.owed;
      carryOn(t); renderPhrase();
    }
    if (sure && holdStart !== null && t - Math.max(holdStart, countFrom) >= toHold()) noteDone(false);
  }
  if (sure) best = Math.max(best, hold);
  $('hold').textContent = fmt(hold);
  updateResults(); drawGraph();
  raf = requestAnimationFrame(tick);
}
function showNothing() {
  $('sung').textContent = '—'; $('sungName').textContent = ''; $('cents').textContent = '—'; $('cents').style.color = '';
  $('mark').style.display = 'none';
}
function updateResults() {
  const voiced = samples.filter((s): s is Sample & { cents: number } => s.cents !== null);
  const total = voiced.reduce((a, s) => a + s.dt, 0);
  const inside = voiced.filter(s => Math.abs(s.cents) <= tol()).reduce((a, s) => a + s.dt, 0);
  $('rTotal').textContent = fmt(total);
  $('rIn').textContent = total ? Math.round(100 * inside / total) + '%' : '0%';
  $('rBest').textContent = fmt(best);
  $('rDev').textContent = voiced.length ? Math.round(voiced.reduce((a, s) => a + Math.abs(s.cents), 0) / voiced.length) : '—';
}
function drawGraph() {
  const end = samples.at(-1)?.t ?? 0, start = Math.max(0, end - 6);
  let first = samples.length;
  while (first && samples[first - 1]!.t >= start) first--;
  drawStrip($('graph'), start, 6, Math.max(0, first - 1));
  drawStrip($('overview'), 0, Math.max(6, end), 0, start);
  $('elapsed').textContent = fmt(end) + ' с';
}
/** Drawn in screen pixels, whatever size the layout has given to the graph. */
function drawStrip(cv: HTMLCanvasElement, start: number, span: number, first: number, highlight = 0) {
  const g = cv.getContext('2d')!, dpr = devicePixelRatio || 1, W = cv.width / dpr, H = cv.height / dpr, limit = tol();
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const y = (c: number) => H / 2 - (Math.max(-100, Math.min(100, c)) / 100) * (H / 2 - 5);
  g.fillStyle = '#4fc04f22'; g.fillRect(0, y(limit), W, y(-limit) - y(limit));
  if (highlight > 0) {
    const x = highlight / span * W;
    g.fillStyle = '#ffffff10'; g.fillRect(x, 0, W - x, H);
    g.fillStyle = '#ffffff66'; g.fillRect(x, 0, 1, H);
  }
  g.strokeStyle = '#2a3238'; g.lineWidth = 1; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  if (!samples.length) return;
  g.lineWidth = 2; g.beginPath();
  let prev: { t: number; cents: number } | null = null, color = '';
  for (let i = first; i < samples.length; i++) {
    const s = samples[i]!;
    if (s.cents === null) { prev = null; continue; }
    const x = (s.t - start) / span * W, next = Math.abs(s.cents) <= limit ? '#4fc04f' : '#e3b341';
    if (next !== color) {
      g.stroke(); g.beginPath(); g.strokeStyle = color = next;
      if (prev) g.moveTo((prev.t - start) / span * W, y(prev.cents));
    }
    if (prev) g.lineTo(x, y(s.cents)); else g.moveTo(x, y(s.cents));
    prev = { t: s.t, cents: s.cents };
  }
  g.stroke();
  if (prev && cv.id === 'graph') {
    g.fillStyle = color; g.beginPath();
    g.arc(Math.min(W - 4, (prev.t - start) / span * W), y(prev.cents), 4, 0, 2 * Math.PI);
    g.fill();
  }
}
/** The window was turned or resized, or the phrase above took another height. */
function resized() {
  for (const cv of [$('graph'), $('overview')] as HTMLCanvasElement[]) {
    const dpr = devicePixelRatio || 1, w = Math.round(cv.clientWidth * dpr), h = Math.round(cv.clientHeight * dpr);
    if (w && h && (cv.width !== w || cv.height !== h)) { cv.width = w; cv.height = h; }
  }
  drawGraph();
}

let recording = false, quiet = new Quiet(0), watch: ReturnType<typeof setInterval> | undefined;
function setRecording(on: boolean) {
  recording = on;
  clearInterval(watch);
  if (on) { quiet = new Quiet(performance.now()); watch = setInterval(watchQuiet, 500); } // a timer: a hidden page gets no frames
  $('start').textContent = on ? 'Стоп' : 'Начать';
  $('start').classList.toggle('recording', on);
}
/** Who has asked for the microphone, until it answers. A sample asks only for as long as it sounds. */
type Asker = 'button' | 'note' | 'sample';
let asker: Asker | null = null;
async function startRecording(by: Asker) {
  if (recording) return;
  if (asker) { if (asker === 'sample') asker = by; return; }
  asker = by;
  $('start').disabled = true;
  try {
    microphone(true, true);
    const c = await audio(), mic = $('mic').value;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('этот браузер не даёт доступ к микрофону, открой страницу в Safari или Chrome');
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, ...(mic ? { deviceId: { exact: mic } } : {}) } });
    by = asker;
    if (by === 'sample' && !sample) { stream.getTracks().forEach(t => t.stop()); microphone(false); return; }
    microphone(true);
    void listMics();
    audio().catch(() => {}); // a phone may pause the sound while it turns the microphone on
    rate = c.sampleRate; analyser = c.createAnalyser(); analyser.fftSize = Leak.length;
    buf = new Float32Array(Leak.length); sent = new Float32Array(Leak.length); leak = new Leak(rate);
    c.createMediaStreamSource(stream).connect(analyser);
  } catch (e) {
    microphone(false);
    if (asker !== 'sample') alert('Нет доступа к микрофону: ' + (e as Error).message);
    else if (sample) say('Без записи: нет доступа к микрофону.');
    return;
  } finally { asker = null; $('start').disabled = false; }
  samples = []; best = 0; voiced = false; holdStart = null; countFrom = 0; lastTs = null; startedAt = performance.now();
  say('');
  // Whoever holds the note has already chosen the place, and a sample keeps its own.
  if (by !== 'button' || led) {
    tail = null; noteStartedAt = null;
    // The phrase is over: the note that sounds is its last one, so that one is sung again.
    if (by === 'note' && mode === 'song' && noteIdx >= PHRASES[phraseIdx]!.notes.length) jumpTo(PHRASES[phraseIdx]!.notes.length - 1);
  } else if (mode === 'song') loadPhrase(phraseIdx);
  setRecording(true);
  raf = requestAnimationFrame(tick);
}
/** The singer forgot to press Stop. */
function watchQuiet() {
  const now = performance.now();
  if (sounding()) quiet.alive(now);
  if (!quiet.over(now)) return;
  stopRecording();
  say('Остановил: полминуты было тихо.');
}
export function stopRecording() {
  hush();
  if (!recording) return;
  cancelAnimationFrame(raf);
  stream?.getTracks().forEach(t => t.stop());
  microphone(false);
  setRecording(false);
  $('mark').style.display = 'none'; $('hold').textContent = '0,0';
  dropTail(); showScale();
}

export function startTrainer(list: Choice[]) {
  // C2 … C6 covers bass to soprano; A3 is a comfortable default for a male voice.
  for (let m = 36; m <= 84; m++) $('note').add(new Option(`${ruName(m)} (${latin(m)})`, String(m)));
  $('note').value = localStorage.getItem('sustain-note') || 57;
  $('tol').value = localStorage.getItem('sustain-tol') || 20;
  for (let k = 2; k >= -12; k--) $('shift').add(new Option(k === 0 ? 'как в оригинале' : k === -12 ? 'на октаву ниже' : `${k > 0 ? '+' : '−'}${Math.abs(k)} полутон.`, String(k)));
  // Before the songs had their tempo, the seconds to hold a note were chosen, 0.5 of them by default.
  const percent = parseFloat(localStorage.getItem('sustain-pace') ?? ''), seconds = parseFloat(localStorage.getItem('sustain-need') ?? '');
  $('pace').value = [percent, seconds * 200, 100].find(x => !Number.isNaN(x)); // the slider itself brings it to its own range and step
  $('exactOct').checked = localStorage.getItem('sustain-exact') === '1';
  mode = localStorage.getItem('sustain-mode') || 'note';

  $('modeNote').onclick = () => setMode('note');
  $('modeSong').onclick = () => setMode('song');
  $('phrase').onchange = () => { stopSong(); loadPhrase(+$('phrase').value); };
  $('song').onchange = () => { selectSong($('song').value); loadPhrase(phraseIdx); };
  $('shift').onchange = () => { localStorage.setItem(songKey('sustain-shift'), String(shift())); stopSong(); renderPhrase(); };
  $('pace').oninput = () => { localStorage.setItem('sustain-pace', $('pace').value); showPace(); };
  $('exactOct').onchange = () => localStorage.setItem('sustain-exact', $('exactOct').checked ? '1' : '0');
  $('prevPhrase').onclick = () => { stopSong(); loadPhrase(phraseIdx - 1); };
  $('nextPhrase').onclick = () => { stopSong(); loadPhrase(phraseIdx + 1); };
  $('restartPhrase').onclick = () => { hush(); loadPhrase(phraseIdx); };
  $('skipNote').onclick = () => { if (noteIdx < PHRASES[phraseIdx]!.notes.length) { lastTs = lastTs ?? performance.now(); noteStartedAt = noteStartedAt ?? lastTs; noteDone(true); } };
  $('mic').onchange = () => localStorage.setItem('sustain-mic', $('mic').value);
  $('tol').oninput = () => { localStorage.setItem('sustain-tol', String(tol())); updateZone(); drawGraph(); };
  $('note').onchange = () => { localStorage.setItem('sustain-note', $('note').value); showScale(); };
  const sounds = $('sound') as HTMLSelectElement;
  sounds.value = localStorage.getItem('sustain-sound') || 'tone';
  if (!sounds.value) sounds.value = 'tone';
  sounds.onchange = () => { localStorage.setItem('sustain-sound', sounds.value); chooseSound(sounds.value); };
  chooseSound(sounds.value);
  // Holding the note means singing along with it.
  holdButton($('play'), () => ({ midi: target(), len: mode === 'song' ? timing().beat : 2 }), () => void startRecording('note'));
  $('playPhrase').onclick = playPhrase;
  $('playSong').onclick = playSong;
  $('start').onclick = () => recording ? stopRecording() : startRecording('button');
  for (const e of ['pointerdown', 'keydown']) addEventListener(e, () => quiet.alive(performance.now()), true);
  navigator.mediaDevices?.addEventListener?.('devicechange', listMics);
  void listMics();
  updateZone(); showPace();
  setSongs(list);
  setMode(mode);
  fold(localStorage.getItem('sustain-folded') === '1');
  $('songTitle').onclick = () => { fold(!$('choose').hidden); localStorage.setItem('sustain-folded', $('choose').hidden ? '1' : '0'); };
  settingsSheet();
  const sizes = new ResizeObserver(resized);
  sizes.observe($('graph')); sizes.observe($('overview'));
  addEventListener('resize', () => { if (mode === 'song') fitPhrase(); });
}
/** Settings lie over the screen and move nothing; the sample can be played while they are open. */
function settingsSheet() {
  const sheet = $('settings') as HTMLDialogElement, opener = $('openSettings') as HTMLElement;
  const close = () => { sheet.close(); opener.focus(); };
  opener.onclick = () => { if (sheet.open) return close(); sheet.show(); opener.setAttribute('aria-expanded', 'true'); };
  $('closeSettings').onclick = close;
  sheet.onclose = () => opener.setAttribute('aria-expanded', 'false');
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && sheet.open) close(); });
  document.addEventListener('pointerdown', e => { if (sheet.open && !(e.target as Element).closest('#settings, #openSettings, .actionbar')) sheet.close(); });
}
