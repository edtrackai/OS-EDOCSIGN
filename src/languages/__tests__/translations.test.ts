import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { english, ENGLISH, headerOf, named, nameOf, readTexts, readTranslation, refusal, sayEnglish } from '../index.js';
import { readPage, stateOf } from '../languages.js';
import { speaker } from '../say.mjs';
import { texts as madeTexts } from './made.js';

const folder = new URL('../', import.meta.url);
const small = readTexts('a.sender\n  text: From {name}\na.pages\n  one: {count} page of {name}\n  other: {count} pages of {name}\na.most\n  text: At most {count} letters\na.end\n  text: The end');
const pages = 'a.pages\n  English one: {count} page of {name}\n  English other: {count} pages of {name}\n';
const polish = (file: string) => readTranslation('pl', file, small);

it.each(readdirSync(folder).filter(name => name.endsWith('.txt') && name !== ENGLISH + '.txt'))('has no mistake in %s', name => {
  const file = readFileSync(new URL(name, folder), 'utf8'), { faults, outdated, missing, confirmed, fingerprint } = readPage(name.slice(0, -4), file);
  // Nobody has to wait for a translation: these texts are shown in English until somebody translates them.
  if (outdated.length + missing.length) console.info(`${name}: outdated ${outdated.join(', ') || 'none'}; missing ${missing.join(', ') || 'none'}`);
  expect(faults).toEqual([]);
  expect(stateOf(file).confirmed, `${name} says it is confirmed, but its fingerprint is ${fingerprint}`).toBe(confirmed);
});

it('takes every text of today in languages with other plural forms, also where the number itself is not said', () => {
  for (const code of ['pl', 'ro'] as const) expect(readTranslation(code, madeTexts(code))).toMatchObject({ faults: [], missing: [], outdated: [] });
});

it('says every number with the right Polish form', () => {
  const { texts, faults } = polish(pages + '  one: {count} strona od {name}\n  few: {count} strony od {name}\n  many: {count} stron od {name}');
  expect(faults).toEqual([]);
  const say = speaker(texts, 'pl');
  expect([1, 2, 5, 12, 22].map(count => say('a.pages', { count, name: 'Ada' }))).toEqual(['1 strona od Ada', '2 strony od Ada', '5 stron od Ada', '12 stron od Ada', '22 strony od Ada']);
});

it('lets a language have plural forms where English has none', () => {
  expect(polish('a.most\n  English: At most {count} letters\n  one: Jedna litera\n  few: {count} litery\n  many: {count} liter').faults).toEqual([]);
  expect(polish('a.most\n  English: At most {count} letters\n  text: Liter najwyżej: {count}').faults).toEqual([]);
});

it('shows English for what is missing, and for what was translated from older words', () => {
  const { texts, outdated, missing, faults } = polish('a.end\n  English: The finish\n  text: Koniec\na.sender\n  English: From {name}\n  text: Od: {name}');
  expect([Object.keys(texts), outdated, missing, faults]).toEqual([['a.sender'], ['a.end'], ['a.pages', 'a.most'], []]);
  const say = speaker(texts, 'pl', speaker(small, ENGLISH));
  expect([say('a.sender', { name: 'Ada' }), say('a.end'), say('a.pages', { count: 1, name: 'Ada' })]).toEqual(['Od: Ada', 'The end', '1 page of Ada']);
  expect(() => say('a.nothing')).toThrow('There is no text with the name a.nothing');
  // One plural form of the English text is enough, and a place that the new words no longer have is not a mistake of the translator.
  expect(polish(pages.replace('{count} page of', 'One page of') + '  one: x {name}\n  few: {count} {name}\n  many: {count} {name}')).toMatchObject({ outdated: ['a.pages'], faults: [], texts: {} });
});

const sender = (words: string) => 'a.sender\n  English: From {name}\n  text: ' + words;
it.each([
  ['an unknown name', 'a.nobody\n  English: x\n  text: y', 'a.nobody: there is no text with this name'],
  ['an unknown place', sender('Od {name} {date}'), 'a.sender: {date} is not in the English text'],
  ['a missing place', sender('Od'), 'a.sender: {name} is missing'],
  ['a translated place', sender('Od {imię}'), 'a.sender: {imię} is not in the English text'],
  ['a bracket alone', sender('Od {name} {'), 'a.sender: a bracket { or } is alone'],
  ['a missing plural form', pages + '  one: {count} {name}\n  many: {count} {name}', 'a.pages: the plural form "few" is missing, for example for 2'],
  ['a number missing in a plural form', pages + '  one: {name}\n  few: {name}\n  many: {count} {name}', 'a.pages: {count} is missing'],
  ['a plural form that Polish does not have', pages + '  one: {count} {name}\n  two: {count} {name}\n  few: {count} {name}\n  many: {count} {name}', 'a.pages: this language has no plural form "two"'],
  ['only one form for a number', pages + '  text: {count} {name}', 'a.pages: it depends on a number, so it needs the plural forms many, one, few'],
  ['plural forms without a number', 'a.end\n  English: The end\n  one: a\n  few: b\n  many: c', 'a.end: it has no number, so it has only one form'],
  ['no English words', 'a.end\n  text: Koniec', 'a.end: the English words are missing that it was made from'],
  ['no translation', 'a.end\n  English: The end', 'a.end: the translation is missing'],
  ...['zajrzyj na https://example.com', 'zajrzyj na example.com', 'zajrzyj na www.example', 'zajrzyj na t.me/abc', 'pisz do ada@example',
    'zajrzyj na x.com', 'zajrzyj na t.co', 'zajrzyj na t.me', 'zajrzyj na m.in', 'zajrzyj na 192.0.2.1', 'zajrzyj na example\u3002com', 'zajrzyj na example\uFF0Ecom', 'zajrzyj na example\uFF61com', 'zajrzyj na example\u2024com', 'приклад\u3002укр', 'παράδειγμα\uFF0Eελ'].map(words => ['an address: ' + words, sender('{name}, ' + words), 'a.sender: it has something like a web or email address, or no space after a full stop']),
  ...['\u200B', '\u00AD', '\u202E', '\u2066', '\u200F', '\u0007', '\uFE0F', '\u2060', '\uE000', '\u3164', '\u115F', '\u034F', '\u2800'].map(sign => ['a sign nobody sees: ' + sign.codePointAt(0)!.toString(16), sender('O' + sign + 'd {name}'), 'a.sender: it has a sign that nobody can see: U+' + sign.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')]),
  ...['\u00A0', '\u2003', '\u3000'].map(space => ['another space: ' + space.codePointAt(0)!.toString(16), sender('Od' + space + '{name}'), 'a.sender: it has another space than the ordinary one: U+' + space.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')]),
  ['many marks on one letter', sender('O' + '\u0323'.repeat(40) + 'd {name}'), 'a.sender: it has a letter with more than three marks'],
  ['a very long text', sender('{name} ' + 'bardzo '.repeat(700)), 'a.sender: it is far longer than in English'],
  ['code for a page', sender('<b>Od</b> {name}'), 'a.sender: it has a sign that is not for texts: < or >'],
  ['a letter from two signs', sender('Os\u0301 {name}'), 'a.sender: it has letters that are put together from several signs'],
])('refuses %s', (_what, file, fault) => {
  const { faults, texts } = polish(file!);
  expect(faults).toContain(fault);
  // What has a mistake is never shown, also when somebody did not look at CI.
  expect(texts).toEqual({});
});

it('allows what ordinary sentences have', () => {
  for (const words of ['Od {name}, m.in. teraz. Koniec', 'Od {name} i/lub m.in./np.', 'Kwota 1250.50 „{name}”', 'Od {name}…', 'Plik (PDF): {name}']) expect(polish(sender(words)).faults).toEqual([]);
});

it('takes the name of a language and its state from the top only when each is there once and the name is nothing but a name', () => {
  for (const name of ['Polski', 'Română', 'Українська', 'Português (Brasil)']) expect(nameOf(`name: ${name}\nstate: draft\na.end\n  text: x`)).toBe(name);
  for (const name of ['English\u202Ekcilc x.com', 'x.com', 'Pol\u00A0ski', 'Pol\u3164ski', 'P', 'P'.repeat(41), 'Polski 1', 'Polski: click here']) expect(() => nameOf(`name: ${name}\nstate: draft`), name).toThrow('The line "name:" needs');
  expect(() => nameOf('state: draft')).toThrow('The line "name:" needs');
  expect(() => headerOf('state: draft\nstate: confirmed on 2027-01-02 by A')).toThrow('This line is there twice at the top: state');
  expect(() => headerOf('name: Polski\nname: English')).toThrow('This line is there twice at the top: name');
  expect(headerOf('state: draft\na.end\n  text: x\nstate: later')).toEqual({ state: 'draft' });
});

it.each([['  English: x\n', 'Line 1: These words have no name'], ['a.b\n  English: x\n  English: y', 'Line 3: These words are there twice'], ['a.b\n  English: x\n  English one: y', 'Line 3: These words are there twice'],
  ['a.b\n  text: x\n  few: y', 'Line 3: These words are there twice'], ['a.b\n  English some: x', 'Line 2: There is no plural form'], ['a.b\n  French: x', 'Line 2: This is neither']])('refuses a file that cannot be read: %j', (file, message) => { expect(() => polish(file)).toThrow(message); });

it('gives a refusal its name and values, and says the same English words as always', () => {
  expect(refusal('answers.a', 'answer_too_long', { question: '“A”', count: 5 })).toEqual({ path: 'answers.a', message: '“A” can have at most 5 letters', text: { name: 'refused.answer_too_long', values: { question: '“A”', count: 5 } } });
  expect(named({ path: 'reason', message: 'Use plain text' })).toEqual({ path: 'reason', message: 'Use plain text', text: { name: 'refused.plain' } });
  const other = { path: 'x', message: 'Some other words' };
  expect(named(other)).toBe(other);
  expect(() => sayEnglish('refused.nothing')).toThrow();
});
