// Russian names of the notes. Everywhere a black key is a sharp, as on the syllables and in the samples.
export const NAMES = ['До', 'До♯', 'Ре', 'Ре♯', 'Ми', 'Фа', 'Фа♯', 'Соль', 'Соль♯', 'Ля', 'Ля♯', 'Си'];
export const nameOf = (midi: number) => NAMES[((midi % 12) + 12) % 12]!;
/** The keys on both sides of a note, a semitone away. Down from a white key a black one is its flat. */
export function neighbours(midi: number): [below: string, above: string] {
  const below = nameOf(midi - 1);
  return [below.endsWith('♯') ? nameOf(midi) + '♭' : below, nameOf(midi + 1)];
}
