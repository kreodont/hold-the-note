// One plain-text song format everywhere: the field on the page, the assistant (MCP) and storage.
//
//   Название: Ёлочка (альт)
//   Голос: альт
//   Тональность: F major
//   Темп: 151
//
//   [Куплет]
//   Ё-лоч-ка ёл-ка
//   C4 C4 C4 F4 F4:3

export type Note = { midi: number; beats: number; syllable: string };
export type Phrase = { notes: Note[] };
export type Section = { name: string; phrases: Phrase[] };
export type Song = { title: string; voice: string; key: string; shift: number; /** quarter notes a minute; 0: not written */ tempo: number; sections: Section[] };
export type Parsed = { song: Song; errors: [] } | { song: null; errors: string[] };

export const LIMITS = {
  text: 60_000, title: 120, name: 60, syllable: 24, phrases: 200, notesInPhrase: 64,
  lowest: 31, highest: 84, // G1..C6: what the page can both play and hear
  shiftMin: -12, shiftMax: 2, tempoMin: 20, tempoMax: 300,
} as const;

const LATIN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
export const latin = (midi: number): string => LATIN[((midi % 12) + 12) % 12]! + (Math.floor(midi / 12) - 1);

/** The Cyrillic letters А В С Е look the same as the Latin ones and are easy to type by mistake. */
const toLatin = (s: string) => s.replace(/[АВСЕавсе]/g, c => ({ А: 'A', В: 'B', С: 'C', Е: 'E' })[c.toUpperCase()]!);
/** MIDI number, or null when the text is not a pitch name. C4 is middle C. */
export function parseNote(text: string): number | null {
  const m = /^([A-Ga-g])([#♯b♭]?)(-?\d)$/.exec(toLatin(text));
  if (!m) return null;
  const accidental = m[2] === '' ? 0 : m[2] === '#' || m[2] === '♯' ? 1 : -1;
  return STEP[m[1]!.toUpperCase()]! + accidental + 12 * (Number(m[3]) + 1);
}

const tokens = (line: string) => line.split(/[ \t|]+/).filter(Boolean);
const LOOKS_LIKE_NOTE = /^\p{L}{1,4}[#b♯♭]*-?\d+(:.*)?$/u;
const isNoteLine = (line: string) => { const t = tokens(line); return t.length > 0 && t.filter(x => LOOKS_LIKE_NOTE.test(x)).length * 2 >= t.length; };

/** "Ё-лоч-ка в лес ~" -> ["Ё-", "лоч-", "ка", "в лес", "~"]. Russian в, с, к have no vowel and join the next syllable. */
export function splitWords(line: string): string[] {
  const out: string[] = [];
  let glued = '';
  for (const word of line.split(/[ \t]+/).filter(Boolean)) {
    if (/^[вск]$/i.test(word)) { glued += word + '\u00a0'; continue; }
    const parts = word.split('-').filter(Boolean);
    // "Si-~-lent": the held note sits inside the word. "Si- ~ lent" means the same.
    parts.forEach((p, i) => { out.push(p === '~' ? p : (i ? '' : glued) + p + (i < parts.length - 1 || word.endsWith('-') ? '-' : '')); });
    if (parts.length) glued = '';
  }
  if (glued) out.push(glued.trim());
  return out;
}
function joinWords(syllables: string[]): string {
  let out = '', inside = false;
  for (const s of syllables) {
    if (s !== '~') inside = s.length > 1 && s.endsWith('-');
    out += s === '~' && inside ? '~-' : inside ? s : s + ' ';
  }
  return out.replaceAll('\u00a0', ' ').trim();
}
const plural = (n: number, one: string, few: string, many: string) => `${n} ${n % 100 > 10 && n % 100 < 20 ? many : n % 10 === 1 ? one : n % 10 > 1 && n % 10 < 5 ? few : many}`;

/** Reads a song. All mistakes come back together, each with its line and the way to fix it. */
export function parseSong(text: unknown): Parsed {
  if (typeof text !== 'string') return { song: null, errors: ['Песня должна быть текстом.'] };
  if (text.length > LIMITS.text) return { song: null, errors: ['Песня слишком длинная.'] };
  const errors: string[] = [], song: Song = { title: '', voice: '', key: '', shift: 0, tempo: 0, sections: [] };
  const lines = text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f\u00a0]/g, ' ').split('\n');
  let words: { line: number; list: string[] } | null = null, phrases = 0, music = false;
  const fail = (n: number, message: string) => { errors.push(`Строка ${n + 1}: ${message}`); };
  const orphan = () => { if (words) fail(words.line, 'после слов нужна строка с нотами, например C4 C4 F4.'); words = null; };
  const field = (n: number, value: string, max: number) => { if (value.length > max) fail(n, `слишком длинно, можно до ${max} знаков.`); return value; };

  lines.forEach((raw, n) => {
    const line = raw.trim();
    if (!line) return;
    const head = !music && /^(название|title|голос|voice|тональность|key|сдвиг|shift|темп|tempo)\s*:\s*(.*)$/i.exec(line);
    if (head) {
      const name = head[1]!.toLowerCase(), value = head[2]!;
      if (name === 'название' || name === 'title') song.title = field(n, value, LIMITS.title);
      else if (name === 'голос' || name === 'voice') song.voice = field(n, value, LIMITS.name);
      else if (name === 'тональность' || name === 'key') song.key = field(n, value, LIMITS.name);
      else if (name === 'темп' || name === 'tempo') {
        const tempo = /^\d+$/.test(value) ? Number(value) : NaN;
        if (tempo >= LIMITS.tempoMin && tempo <= LIMITS.tempoMax) song.tempo = tempo;
        else fail(n, `темп это целое число четвертей в минуту от ${LIMITS.tempoMin} до ${LIMITS.tempoMax}, например «Темп: 104».`);
      } else {
        const shift = /^[+−-]?\d+$/.test(value) ? Number(value.replace('−', '-')) : NaN;
        if (shift >= LIMITS.shiftMin && shift <= LIMITS.shiftMax) song.shift = shift;
        else fail(n, `сдвиг это целое число полутонов от ${LIMITS.shiftMin} до ${LIMITS.shiftMax}.`);
      }
      return;
    }
    music = true;
    const section = /^\[(.*)\]$/.exec(line);
    if (section) {
      orphan();
      const name = section[1]!.trim();
      if (!name) fail(n, 'в скобках нужно название части, например [Куплет].');
      song.sections.push({ name: field(n, name, LIMITS.name), phrases: [] });
      return;
    }
    if (!isNoteLine(line)) {
      orphan();
      words = { line: n, list: splitWords(line) };
      const long = words.list.find(s => s.length > LIMITS.syllable);
      if (long) fail(n, `слог «${long.slice(0, 30)}» слишком длинный. Раздели слова на слоги дефисами: Ё-лоч-ка.`);
      if (words.list[0] === '~') fail(n, 'знак ~ тянет предыдущий слог, с него нельзя начать фразу.');
      return;
    }
    const written = tokens(line), notes = written.map((token): Note => {
      const [pitch = '', length] = token.split(/:(.*)/s), midi = parseNote(pitch), beats = length === undefined ? 1 : Number(length.replace(',', '.'));
      if (midi === null) fail(n, `не понимаю ноту «${token.slice(0, 20)}». Нужна латинская буква C D E F G A B, при необходимости # или b, и номер октавы: C4, F#3, Bb4. C4 это до первой октавы, си пишется B.`);
      else if (midi < LIMITS.lowest || midi > LIMITS.highest) fail(n, `нота ${token} вне диапазона ${latin(LIMITS.lowest)}…${latin(LIMITS.highest)}.`);
      if (!(beats >= 0.125 && beats <= 16)) fail(n, `длительность в «${token.slice(0, 20)}» должна быть числом долей от 0.125 до 16, например C4:2.`);
      return { midi: midi ?? 60, beats, syllable: '' };
    });
    if (words) {
      const list = (words as { list: string[] }).list;
      if (list.length !== notes.length) {
        const pairs = Array.from({ length: Math.max(list.length, notes.length) }, (_, i) => `${list[i] ?? '?'}=${written[i]?.slice(0, 8) ?? '?'}`).slice(0, 40).join(' ');
        fail(n, `${plural(list.length, 'слог', 'слога', 'слогов')} и ${plural(notes.length, 'нота', 'ноты', 'нот')}, а должно быть поровну. Сейчас выходит: ${pairs}. Если слог тянется на несколько нот, поставь за ним ~ на каждую лишнюю ноту.`);
      }
      notes.forEach((note, i) => { note.syllable = list[i] ?? ''; });
      words = null;
    }
    if (notes.length > LIMITS.notesInPhrase) fail(n, `в одной фразе больше ${LIMITS.notesInPhrase} нот, раздели её на несколько.`);
    if (++phrases === LIMITS.phrases + 1) fail(n, `в песне больше ${LIMITS.phrases} фраз.`);
    if (!song.sections.length) song.sections.push({ name: 'Песня', phrases: [] });
    song.sections.at(-1)!.phrases.push({ notes });
  });
  orphan();
  if (!song.title) errors.unshift('Нет названия. Первая строка: «Название: ...».');
  song.sections = song.sections.filter(s => s.phrases.length);
  if (!song.sections.length && !errors.some(e => e.startsWith('Строка'))) errors.push('Нет ни одной строки с нотами, например C4 C4 F4.');
  return errors.length ? { song: null, errors: errors.length > 12 ? [...errors.slice(0, 12), `И ещё ошибок: ${errors.length - 12}.`] : errors } : { song, errors: [] };
}

/** The tidy form of a song; parseSong(formatSong(song)) gives the same song. */
export function formatSong(song: Song): string {
  const head = [`Название: ${song.title}`, song.voice && `Голос: ${song.voice}`, song.key && `Тональность: ${song.key}`, song.shift && `Сдвиг: ${song.shift}`, song.tempo && `Темп: ${song.tempo}`].filter(Boolean).join('\n');
  const phrase = (p: Phrase) => {
    const notes = p.notes.map(n => latin(n.midi) + (n.beats === 1 ? '' : `:${n.beats}`)).join(' ');
    return p.notes[0]!.syllable ? `${joinWords(p.notes.map(n => n.syllable))}\n${notes}` : notes;
  };
  return [head, ...song.sections.map(s => `[${s.name}]\n${s.phrases.map(phrase).join('\n\n')}`)].join('\n\n') + '\n';
}

export const phraseText = (p: Phrase): string => joinWords(p.notes.map(n => n.syllable).filter(s => s && s !== '~')).replace(/-(?=\S)/g, '');
/** What the chip above the note shows. */
export const chipText = (syllable: string): string => (!syllable ? '·' : syllable === '~' ? '~' : syllable.replace(/[-,.?!;:…]+$/u, '') || syllable);
export const songStats = (song: Song) => {
  const phrases = song.sections.flatMap(s => s.phrases);
  return { phrases: phrases.length, notes: phrases.reduce((a, p) => a + p.notes.length, 0) };
};

const GAP = 0.05; // s of silence, so that a repeated note is heard as another one
/** How long the notes last at `percent` of the length written in the song, s. The gap is taken from the note, so that
    the song keeps its tempo; a song without one goes as it always has: 96, and the gaps come on top. */
export function pace({ tempo }: Pick<Song, 'tempo'>, percent: number) {
  const beat = 60 / (tempo || 96) * percent / 100;
  const note = (beats: number) => {
    const all = beats * beat, rest = tempo ? Math.min(GAP, all / 4) : GAP;
    return { len: tempo ? all - rest : all, rest };
  };
  return {
    beat, note,
    /** How long a note must be held to count: most of what is played, but never so short that a rustle would do. */
    hold: (beats: number) => Math.max(0.1, 0.8 * note(beats).len),
    /** The pause between two phrases of the whole song. A song with a tempo keeps its metre: the time to breathe is in the last note. */
    breath: tempo ? 0 : Math.max(0.5, beat),
  };
}
