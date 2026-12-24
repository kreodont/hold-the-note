import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chipText, formatSong, parseNote, parseSong, phraseText, songStats, splitWords } from '../src/shared/song.ts';
import { ELOCHKA, elochka } from '../src/shared/elochka.ts';

test('the shared song survives reading and writing unchanged', () => {
  assert.equal(formatSong(elochka), ELOCHKA);
  assert.deepEqual(songStats(elochka), { phrases: 5, notes: 44 });
  assert.equal(phraseText(elochka.sections[1]!.phrases[0]!), 'Пусть эта ёлочка в праздничный час');
});
test('pitch names, including Cyrillic look-alikes', () => {
  assert.equal(parseNote('C4'), 60); assert.equal(parseNote('Bb3'), 58); assert.equal(parseNote('A#3'), 58);
  assert.equal(parseNote('Cb4'), 59); assert.equal(parseNote('a4'), 69); assert.equal(parseNote('С4'), 60); assert.equal(parseNote('В3'), 59);
  for (const bad of ['', 'H4', 'C', '4', 'C##4', 'До4']) assert.equal(parseNote(bad), null, bad);
});
test('syllables', () => {
  assert.deepEqual(splitWords('Ё-лоч-ка в лес ~ к нам'), ['Ё-', 'лоч-', 'ка', 'в\u00a0лес', '~', 'к\u00a0нам']);
  for (const held of ['Si-~-lent night', 'Si- ~ lent night', 'Si-~ lent night']) assert.deepEqual(splitWords(held), ['Si-', '~', 'lent', 'night'], held);
  const { song } = parseSong('Название: x\nSi-~-~-lent night ~\nF4 G4 A4 F4 D4 C4');
  assert.equal(phraseText(song!.sections[0]!.phrases[0]!), 'Silent night');
  assert.match(formatSong(song!), /\nSi-~-~-lent night ~\n/);
  assert.equal(chipText('лоч-'), 'лоч'); assert.equal(chipText('час,'), 'час'); assert.equal(chipText(''), '·');
});
test('the shortest song, English headers, lengths, bar lines, notes without words', () => {
  const { song, errors } = parseSong('Title: Test\nC4 D4:2 | E4:0,5\n\nla ~\nBb3 A3');
  assert.deepEqual(errors, []);
  assert.deepEqual(song!.sections[0]!.phrases.map(p => p.notes.map(n => [n.midi, n.beats, n.syllable])), [[[60, 1, ''], [62, 2, ''], [64, 0.5, '']], [[58, 1, 'la'], [57, 1, '~']]]);
  assert.deepEqual(parseSong(formatSong(song!)).song, song);
});
test('all mistakes come back at once, with line numbers', () => {
  const { song, errors } = parseSong('[Куплет]\nЁ-лоч-ка\nC4 C4\n\nла ла\nH4 C9\n\nсло-ва\n\n[Припев]\nС4:x');
  assert.equal(song, null);
  const text = errors.join('\n');
  assert.match(text, /Нет названия/);
  assert.match(text, /Строка 3: 3 слога и 2 ноты.*Ё-=C4 лоч-=C4 ка=\?/);
  assert.match(text, /Строка 6: не понимаю ноту «H4»/); assert.match(text, /Строка 6: нота C9 вне/);
  assert.match(text, /Строка 8: после слов нужна строка с нотами/); assert.match(text, /Строка 11: длительность/);
});
test('odd input never throws', () => {
  for (const x of [null, 1, '', '\n\n', '[]', '~', '-', '- -', 'Название:', 'Название: x\n~\nC4', 'в', 'x'.repeat(70_000), '{"title":"x"}']) assert.ok(parseSong(x).errors.length, String(x).slice(0, 20));
});
