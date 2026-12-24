// One-time move of private songs from the original single-page trainer into a personal library.
//
//   node scripts/import-from-page.ts path/to/index.html
//
// Asks for the personal link, converts the private block of the page in memory, seals each song with
// the person's key and uploads it. Nothing is written to disk; only the number of songs is printed.
// Safe to repeat: a song whose title is already in the library is skipped.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { runInNewContext } from 'node:vm';
import { accountFrom, context, newId, open, seal, type StoredSong } from '../src/shared/crypto.ts';
import { chipText, formatSong, latin, parseNote, parseSong } from '../src/shared/song.ts';

type Row = [string, string, number?] | { text: string; notes: number[]; syl: string[] };
type Old = { title: string; sections: [string, Row[]][] };

const page = readFileSync(process.argv[2] ?? '', 'utf8');
const block = /\/\* private:start \*\/([\s\S]*?)\/\* private:end \*\//.exec(page)?.[1];
const helpers = /const SPLIT = \{\};\nfunction syllables[\s\S]*?\n\}\n/.exec(page)?.[0], line = /function line\([\s\S]*?\n\}\n/.exec(page)?.[0];
if (!block || !helpers || !line) throw new Error('This page has no private songs block.');
const { songs, SPLIT, syllables } = runInNewContext(`const songs = {};\n${helpers}\n${line}\n${block}\n({ songs, SPLIT, syllables })`, { parseNote }, { timeout: 2000 }) as
  { songs: Record<string, Old>; SPLIT: Record<string, string>; syllables: (text: string, count: number, stretchAt?: number) => string[] };

/** The words with hyphens between syllables; punctuation stays where it was. */
function hyphenate(text: string, count: number, stretchAt?: number): string {
  const out = text.split(/\s+/).flatMap(word => {
    const parts = SPLIT[word.toLowerCase().replace(/[^a-z'-]/g, '')]?.split(' ');
    if (!parts) return [word.replace(/^-/, '')];
    const tail = /[^\p{L}'-]*$/u.exec(word)![0];
    if (/^\p{Lu}/u.test(word)) parts[0] = parts[0]![0]!.toUpperCase() + parts[0]!.slice(1);
    return parts.map((p, i) => p.replace(/^-/, '') + (i < parts.length - 1 ? '-' : tail));
  });
  while (out.length < count) out.splice(stretchAt ?? out.length, 0, '~');
  // The page has a phrase with fewer notes than syllables: the last note takes the rest of the words.
  if (out.length > count) out.push(out.splice(count - 1).join(' ').replaceAll('- ', ''));
  return out.map(s => s.endsWith('-') ? s : s + ' ').join('').trim();
}
const plain = (s: string) => chipText(s).replace(/[^\p{L}'~]/gu, '');
const texts = Object.entries(songs).map(([id, song]) => {
  const expected: { notes: number[]; syl: string[] }[] = [];
  const sections = song.sections.map(([name, rows]) => `[${name}]\n` + rows.map(row => {
    const [notes, syl, words] = Array.isArray(row)
      ? (() => { const n = row[1].split(' ').map(x => parseNote(x)!); return [n, syllables(row[0], n.length, row[2]), hyphenate(row[0], n.length, row[2])] as const; })()
      : [row.notes, row.syl, row.syl.map((s, i) => { const rest = row.syl[i + 1]; return s + (rest === undefined || rest === '~' || s === '~' ? ' ' : joined(row, i) ? '-' : ' '); }).join('').trim()] as const;
    expected.push({ notes: [...notes], syl: [...syl] });
    return `${words}\n${notes.map(latin).join(' ')}`;
  }).join('\n\n')).join('\n\n');
  // The old page starts this one an octave lower.
  const { song: parsed, errors } = parseSong(`Название: ${song.title}\n${id === 'bohemian' ? 'Сдвиг: -12\n' : ''}\n${sections}`);
  if (!parsed) throw new Error(`Song ${id}: ${errors.length} mistakes, first at ${errors[0]!.split(':')[0]}`);
  parsed.sections.flatMap(s => s.phrases).forEach((p, i) => {
    const same = p.notes.length === expected[i]!.notes.length && p.notes.every((n, k) => n.midi === expected[i]!.notes[k] && (plain(n.syllable) === plain(expected[i]!.syl[k]!) || k === p.notes.length - 1 && plain(n.syllable).startsWith(plain(expected[i]!.syl[k]!))));
    if (!same) throw new Error(`Song ${id}, phrase ${i + 1}: differs from the page`);
  });
  return { title: parsed.title, text: formatSong(parsed), phrases: expected.length };
});
/** Whether syllable i and the next one belong to one word, judged by the phrase as the page shows it. */
function joined(row: { text: string; syl: string[] }, i: number): boolean {
  const real = row.syl.filter(s => s !== '~'), k = row.syl.slice(0, i + 1).filter(s => s !== '~').length;
  let at = 0;
  for (const s of real.slice(0, k)) at = row.text.indexOf(s, at) + s.length;
  return row.text[at] !== ' ';
}
console.log(`Ready: ${texts.length} songs, phrases: ${texts.map(t => t.phrases).join(' and ')}. Notes and syllables match the page.`);
if (process.argv.includes('--check')) process.exit();

const ask = createInterface({ input: process.stdin, output: process.stdout });
const [, origin, secret] = /^(https?:\/\/[^/]+)\/#k=([A-Za-z0-9_-]{43})$/.exec((await ask.question('Personal link: ')).trim()) ?? [];
ask.close();
if (!origin || !secret) throw new Error('This is not a personal link.');
const me = await accountFrom(secret);
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(origin + path, { method, headers: { authorization: `Bearer ${me.auth}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!res.ok) throw new Error(`${method} ${path.split('/')[2]}: ${res.status}`);
  return res.json() as Promise<any>;
};
const have = new Set<string>();
for (const row of (await call('GET', '/api/songs')).songs) have.add(parseSong((await open<StoredSong>(me.vault, context.song(row.id), row.blob)).text).song?.title ?? '');
let added = 0;
for (const { title, text } of texts) {
  if (have.has(title)) continue;
  const id = newId();
  await call('PUT', `/api/songs/${id}`, { base: 0, op: newId(), blob: await seal(me.vault, context.song(id), { text }) });
  added++;
}
console.log(`Added: ${added}, already there: ${texts.length - added}.`);
