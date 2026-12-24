import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nameOf, neighbours } from '../src/client/names.ts';

test('the keys next to a note: flats below, sharps above', () => {
  const all = Array.from({ length: 12 }, (_, i) => { const [a, b] = neighbours(60 + i); return `${a} ${nameOf(60 + i)} ${b}`; });
  assert.deepEqual(all, ['Си До До♯', 'До До♯ Ре', 'Ре♭ Ре Ре♯', 'Ре Ре♯ Ми', 'Ми♭ Ми Фа', 'Ми Фа Фа♯', 'Фа Фа♯ Соль', 'Соль♭ Соль Соль♯', 'Соль Соль♯ Ля', 'Ля♭ Ля Ля♯', 'Ля Ля♯ Си', 'Си♭ Си До']);
});
