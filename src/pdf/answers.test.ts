import { expect, it } from 'vitest';
import { formatValue, layoutAnswers, proposeInitials } from './blanks.js';
import { createPdfEngine } from './index.js';
import { answerLength, InputFieldInputSchema, LIMITS, type InputFieldInput } from '../contract/index.js';

const box = { page: 1, x: 10, y: 50, width: 200, height: 20 };
const input = (key: string, kind: string, more: object = {}): InputFieldInput => InputFieldInputSchema.parse({ signer: 'one', key, label: key, kind, boxes: [box], ...more });
const initialsBox = { page: 2, x: 10, y: 50, width: 60, height: 20 };

it('prints what is right also when something else is wrong, and asks for nothing that is missing yet', () => {
  const asked = [input('name', 'text'), input('born', 'date'), input('rent', 'money', { symbol: '£' }), input('agreed', 'checkbox')];
  const typed = { answers: { name: '王 Ann', born: 'tomorrow', rent: '1250.5' } };
  const early = layoutAnswers(asked, [initialsBox], typed, false);
  expect(early.lines.map(({ text }) => text)).toEqual(['[U+738B] Ann', '£1,250.50']);
  expect(early.lines.every(({ width }) => width > 20 && width < 200)).toBe(true);
  expect(early.issues.map(({ path }) => path)).toEqual(['answers.born']);
  const late = layoutAnswers(asked, [initialsBox], typed, true);
  expect(late.issues.map(({ path }) => path).sort()).toEqual(['answers.agreed', 'answers.born', 'initials']);
});

it('gives back every key, also of what was left empty or not ticked', () => {
  const asked = [input('note', 'lines', { required: false }), input('news', 'checkbox', { required: false }), input('agreed', 'checkbox')];
  expect(layoutAnswers(asked, [], { answers: { agreed: true, note: '  ' } }, true)).toEqual({ answers: { note: '', news: false, agreed: true }, lines: [], issues: [] });
});

it('refuses answers that nobody asked for and the wrong kind of answer', () => {
  const paths = (answers: Record<string, string | boolean>, initials?: string) => layoutAnswers([input('name', 'text'), input('agreed', 'checkbox')], [], { answers, initials }, true).issues.map(({ path }) => path).sort();
  expect(paths({ name: 'A', agreed: true })).toEqual([]);
  expect(paths({ name: 'A', agreed: true, other: 'x', toString: 'x' })).toEqual(['answers.other', 'answers.toString']);
  expect(paths({ name: true, agreed: 'true' })).toEqual(['answers.agreed', 'answers.name']);
  expect(paths({ name: 'A', agreed: true }, 'AB')).toEqual(['initials']);
});

it('counts the letters as they are printed, so the room that was settled is always enough', () => {
  const asked = [input('name', 'lines', { maxLength: 30, boxes: [{ ...box, width: 500, height: 700 }] })];
  // This one letter becomes three.
  expect('\uFB2C'.normalize('NFC')).toHaveLength(3);
  expect(layoutAnswers(asked, [], { answers: { name: '\uFB2C'.repeat(10) } }, true).issues).toEqual([]);
  expect(layoutAnswers(asked, [], { answers: { name: '\uFB2C'.repeat(11) } }, true).issues[0]!.message).toBe('“name” can have at most 30 letters');
});

it('refuses a letter with more marks than any language needs, before it does any work on them', () => {
  const asked = [input('name', 'text', { boxes: [{ ...box, width: 800 }] })], message = (name: string) => layoutAnswers(asked, [], { answers: { name } }, true).issues[0]?.message;
  expect(message('a' + '\u0300'.repeat(31))).toBe('“name” has a letter with more than 30 accents or other marks');
  expect(message('a' + '\u0300'.repeat(30))).not.toContain('accents');
  // Four units are one letter here, so 200 letters can arrive as 800 units.
  expect(answerLength('α\u0313\u0300\u0345')).toBe(1);
  const long = (times: number) => layoutAnswers([input('name', 'lines', { maxLength: 200, boxes: [{ ...box, width: 800, height: 400 }] })], [], { answers: { name: 'α\u0313\u0300\u0345'.repeat(times) } }, true).issues;
  expect(long(200)).toEqual([]);
  expect(long(201)[0]!.message).toBe('“name” can have at most 200 letters');
});

it('never prints more than 8 letters for each one that is counted, whatever it is', () => {
  let worst = 0;
  for (let code = 0; code <= 0x10ffff; code++) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const letter = String.fromCodePoint(code), counted = letter.normalize('NFC').length;
    // Nobody is refused for the way in which a keyboard writes a letter.
    expect(letter.normalize('NFD').length / counted).toBeLessThanOrEqual(4);
    worst = Math.max(worst, formatValue(letter).length / counted);
  }
  expect(worst).toBe(8);
}, 30_000);

it('prints every answer that is as long as it may be, also with the letters that need the most room', () => {
  // One unit, two units, one that becomes three, one of two units that becomes six, and all of them together.
  for (const letters of ['\uffff', '王', '\u{10ffff}', '😀', '\uFB2C', '\u{1D160}', '王😀\uFB2C\u{1D160}e\u0301']) {
    const places = [1, 2].map(page => ({ page, x: 0, y: 0, width: 800, height: 800 }));
    const asked = [input('a', 'lines', { size: 6, maxLength: 6250, boxes: places })];
    const text = letters.repeat(Math.floor(6250 / answerLength(letters)));
    const { issues, lines } = layoutAnswers(asked, [], { answers: { a: text } }, true);
    const printed = lines.reduce((sum, line) => sum + line.text.length, 0);
    // Only the box can be too small for it, never the room that was settled.
    if (issues.length) expect(issues[0]!.message, letters).toMatch(/does not fit in its place/);
    else expect(printed).toBeLessThanOrEqual(LIMITS.printedChars);
    expect(2 * formatValue(text).length, letters).toBeLessThanOrEqual(LIMITS.printedChars);
    expect(layoutAnswers(asked, [], { answers: { a: text + letters } }, true).issues[0]!.message).toBe('“a” can have at most 6250 letters');
  }
});

it('takes one to five letters that can be printed as initials', () => {
  const taken = (initials: string, width = 60, height = 20) => layoutAnswers([], [{ ...initialsBox, width, height }], { initials }, true);
  expect(taken(' JvdB ')).toMatchObject({ initials: 'JvdB', issues: [], lines: [{ page: 2, text: 'JvdB' }] });
  for (const wrong of ['', '  ', 'ABCDEF', '王', '1', '—', 'A\u0301\u0301']) expect(taken(wrong).issues.map(({ path }) => path), wrong).toEqual(['initials']);
  // The smallest box holds five wide letters, but not five of the widest ones.
  const { width, height } = LIMITS.initialsBoxMinPt;
  expect(taken('WWWWW', width, height).issues).toEqual([]);
  expect(taken('ǄǄǄǄǄ', width, height).issues[0]!.message).toContain('too wide');
});

it('proposes initials only when they can be printed', () => {
  expect(['Ann Smith', 'José van der Berg', "Mary-Jane O'Neill", 'Ян Ковальський', '王 小明', 'a b c d e f g', 'محمد'].map(proposeInitials))
    .toEqual(['AS', 'JVDB', 'MJO', 'ЯК', null, 'ABCDE', null]);
});

it('checks the places before anything is sent', () => {
  const pdf = createPdfEngine(), pages = [{ widthPt: 600, heightPt: 800 }];
  const place = (...inputs: InputFieldInput[]) => () => pdf.assertPlacement(pages, { mode: 'fields', fields: [], inputs }, []);
  expect(place(input('a', 'text'), input('b', 'checkbox', { boxes: [{ page: 1, x: 592, y: 0, width: 8, height: 8 }] }))).not.toThrow();
  const wrong = (error: string, ...inputs: InputFieldInput[]) => { try { place(...inputs)(); expect.unreachable(); } catch (thrown) { expect((thrown as { issues: unknown[] }).issues).toEqual([{ path: expect.any(String), message: expect.stringContaining(error) }]); } };
  wrong('does not fit on its page', input('a', 'checkbox', { boxes: [{ page: 2, x: 0, y: 0, width: 8, height: 8 }] }));
  wrong('too small for a date', input('a', 'date', { boxes: [{ ...box, width: 40 }] }));
  wrong('currency sign', input('a', 'money', { symbol: '1' }));
});

it('lays out the most that one signer can send without keeping others waiting', () => {
  const asked = Array.from({ length: 50 }, (_, n) => input('k' + n, 'lines', { maxLength: 125, size: 6, boxes: [0, 1].map(part => ({ page: 1 + n, x: 1, y: 1 + 400 * part, width: 500, height: 390 })) }));
  const answers = Object.fromEntries(asked.map(({ key }) => [key, '王'.repeat(125)]));
  layoutAnswers(asked, [], { answers }, true);
  const start = performance.now();
  const { lines, issues } = layoutAnswers(asked, [], { answers }, true);
  expect([issues, lines.reduce((sum, { text }) => sum + text.length, 0)]).toEqual([[], 100_000]);
  expect(performance.now() - start).toBeLessThan(1000);
});
