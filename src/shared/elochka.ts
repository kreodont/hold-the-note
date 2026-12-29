import { parseSong } from './song.ts';

// Alto part, its rhythm and tempo from a choir practice recording, a waltz; words by I. Shaferan, music by O. Feltsman.
export const ELOCHKA = `Название: Ёлочка-ёлка, лесной аромат (альт)
Голос: альт
Тональность: F major
Темп: 151

[Куплет]
Ё-лоч-ка ёл-ка лес-ной а-ро-мат
C4 C4 C4 F4 F4 F4 C4 C4 C4 C4:3

О-чень ей ну-жен кра-си-вый на-ряд
G4 G4 F4 E4 D4 E4 F4 F4 D4 C4:3

[Припев]
Пусть э-та ё-лоч-ка в празд-нич-ный час
F4 F4 F4 D#4 D#4 D#4 D4 D4 D4 F4:3

Каж-дой и-го-лоч-кой ра-ду-ет нас
F4 F4 F4 E4 E4 E4 D4 D4 D4 G4:3

Ра-ду-ет нас
C4 C4 C4 F4:3
`;
export const elochka = parseSong(ELOCHKA).song!;
