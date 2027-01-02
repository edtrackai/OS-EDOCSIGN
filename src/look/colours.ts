import type { LookColours } from '../contract/index.js';

/** What words and lines stand on, as in page.css. Each pair is a box and the page around it. */
export const GROUNDS = { light: ['#ffffff', '#eef1f4'], dark: ['#20262d', '#14191e'] } as const;
/** The least difference that people with weak eyes need to read words (WCAG 2.2, AA), for the letters on a button in any colour. */
export const READABLE = 4.5;
/** For words in the colour on our own pages (AAA), because thin letters look weaker than they measure. */
export const EASY = 7;

const parts = (colour: string) => [1, 3, 5].map(at => parseInt(colour.slice(at, at + 2), 16));
function luminance(colour: string): number {
  const [r, g, b] = parts(colour).map(value => value / 255).map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high! + 0.05) / (low! + 0.05);
}

/** The colour itself when it can be read on all these grounds. Otherwise as little darker or lighter as it takes. */
function readable(colour: string, grounds: readonly string[], towards: 0 | 255): string {
  for (let step = 0; ; step++) {
    const made = '#' + parts(colour).map(value => Math.round(value + (towards - value) * step / 50).toString(16).padStart(2, '0')).join('');
    if (step === 50 || grounds.every(ground => contrast(made, ground) >= EASY)) return made;
  }
}

/** No colour is refused: black or white can be read on every one, and the rest is worked out from it. */
export function lookColours(accent: string): LookColours {
  return {
    button: accent,
    buttonText: contrast(accent, '#ffffff') >= contrast(accent, '#000000') ? '#ffffff' : '#000000',
    light: readable(accent, GROUNDS.light, 0),
    dark: readable(accent, GROUNDS.dark, 255),
  };
}
