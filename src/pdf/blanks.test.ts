import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import fontkit from '@pdf-lib/fontkit';
import { describe, expect, it } from 'vitest';
import { PDFDocument, PDFName, PDFNumber, StandardFonts, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { BlankSchema, EsignError, type Blank, type ErrorIssue } from '../contract/index.js';
import { engine, fixture } from './fixtures.js';
import { fontCharacters, textWidth } from './font-text.mjs';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const box = { page: 1, x: 40, y: 60, width: 200, height: 20 };
const blank = (extra: Record<string, unknown> = {}): Blank => BlankSchema.parse({ key: 'rent', label: 'Rent', kind: 'text', boxes: [box], ...extra });
/** The words that stand in the boxes, in the order of the lines. */
const print = (extra: Record<string, unknown>, value: string) => engine.layoutValues([blank(extra)], { rent: value }).lines.map(line => line.text);
function issues(work: () => unknown): ErrorIssue[] {
  try { work(); } catch (error) { if (error instanceof EsignError && error.code === 'invalid_request') return [...error.issues!]; throw error; }
  return [];
}
const later = async (work: Promise<unknown>) => { const error = await work.then(() => undefined, (error: EsignError) => error); return error ? [...error.issues!] : []; };

/** Every piece of text as a reader sees it: what it says and where its first letter stands. */
async function marks(bytes: Uint8Array) {
  const doc = await getDocument({ data: new Uint8Array(bytes) }).promise;
  try {
    return await Promise.all(Array.from({ length: doc.numPages }, async (_, index) => {
      const page = await doc.getPage(index + 1), viewport = page.getViewport({ scale: 1 });
      return (await page.getTextContent()).items.flatMap(item => {
        if (!('str' in item) || !item.str.trim()) return [];
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const [endX, endY] = viewport.convertToViewportPoint(item.transform[4] + item.transform[0], item.transform[5] + item.transform[1]);
        return [{ text: item.str, x: x!, y: y!, upright: endX! > x! && Math.abs(endY! - y!) < 0.01 }];
      });
    }));
  } finally { await doc.cleanup(); }
}

describe('what was filled in', () => {
  it('prints dates and amounts for people, and refuses what is not one', () => {
    expect(print({ kind: 'date' }, '2027-01-02')).toEqual(['2 January 2027']);
    expect(print({ kind: 'date' }, '2028-02-29')).toEqual(['29 February 2028']);
    for (const value of ['2027-02-29', '2027-13-01', '0000-01-01', '2 January 2027', '2027-1-2', '+02027-01-02', '2027-01-02T10:00:00Z'])
      expect(issues(() => print({ kind: 'date' }, value)), value).toEqual([{ path: 'values.rent', message: expect.stringContaining('for example 2027-01-31') }]);
    expect(print({ kind: 'money', symbol: '£' }, '1250')).toEqual(['£1,250']);
    expect(print({ kind: 'money', symbol: 'EUR' }, '1234567.5')).toEqual(['EUR 1,234,567.50']);
    // Larger than a number can hold exactly with its pennies.
    expect(print({ kind: 'money' }, '999999999999.99')).toEqual(['999,999,999,999.99']);
    expect(print({ kind: 'money' }, '0')).toEqual(['0']);
    for (const value of ['1,250.00', '-5', '1e3', '007', '5.', '.5', '5.123', '£5', '1234567890123', '٣'])
      expect(issues(() => print({ kind: 'money' }, value)), value).toEqual([{ path: 'values.rent', message: expect.stringContaining('for example 1250.50') }]);
  });

  it('names every problem by the key of its blank', () => {
    const blanks = [blank(), blank({ key: 'start', label: 'Start', kind: 'date' }), blank({ key: 'note', label: 'Note', kind: 'lines', required: false })];
    expect(issues(() => engine.layoutValues(blanks, { start: 'soon', note: '', other: 'x', toString: 'x' })).map(issue => issue.path))
      .toEqual(['values.other', 'values.toString', 'values.rent', 'values.start']);
    expect(issues(() => engine.layoutValues(blanks, { rent: '   ', start: '2027-01-02' }))).toEqual([{ path: 'values.rent', message: 'Rent has to be filled in' }]);
    expect(issues(() => engine.layoutValues(blanks, { rent: 'a\nb', start: '2027-01-02' }))[0]!.path).toBe('values.rent');
    expect(issues(() => engine.layoutValues(blanks, { rent: 'a\u202eb', start: '2027-01-02' }))[0]!.path).toBe('values.rent');
    // Empty texts are left out, and the rest is kept as it was typed.
    expect(engine.layoutValues(blanks, { rent: ' 5 rooms ', start: '2027-01-02', note: ' \n ' }).values).toEqual({ rent: '5 rooms', start: '2027-01-02' });
  });

  it('refuses a text that does not fit instead of shortening it or making it smaller', () => {
    const line = engine.layoutValues([blank()], { rent: 'x'.repeat(25) }).lines;
    expect(line).toEqual([{ page: 1, x: 41, y: expect.closeTo(77.25), size: 11, text: 'x'.repeat(25) }]);
    const tooLong = [{ path: 'values.rent', message: 'The text for Rent does not fit in its place on the document. Make it shorter' }];
    expect(issues(() => print({}, 'x'.repeat(40)))).toEqual(tooLong);
    // The smallest box decides.
    expect(issues(() => print({ boxes: [box, { ...box, y: 100, width: 50 }] }, 'x'.repeat(25)))).toEqual(tooLong);
    const room = { kind: 'lines', boxes: [{ ...box, height: 40 }] };
    expect(print(room, 'One two three four five six seven eight nine')).toEqual(['One two three four five six seven', 'eight nine']);
    expect(print(room, 'One\r\n\r\nthree')).toEqual(['One', 'three']);
    expect(print(room, 'x'.repeat(40)).join('')).toBe('x'.repeat(40));
    expect(issues(() => print(room, 'One\n2\n3\n4'))).toEqual(tooLong);
    expect(issues(() => print(room, 'x'.repeat(10_000)))).toEqual(tooLong);
  });

  it('keeps symbols, and prints letters without a glyph as their code', () => {
    expect(print({}, '£5 + 3% €')).toEqual(['£5 + 3% €']);
    expect(print({}, 'A 王')).toEqual(['A [U+738B]']);
    expect(engine.formatValue('A 王')).toBe('A [U+738B]');
    // These have no picture at all, so nobody would see that they are there.
    for (const hidden of ['\ufffc', '\u2028', '\u2029']) expect(engine.formatValue(`A${hidden}B`)).toMatch(/^A\[U\+[0-9A-F]{4}\]B$/);
  });

  it('measures every letter as wide as it is drawn', () => {
    const font = fontkit.create(readFileSync(new URL('./DejaVuSans.ttf', import.meta.url)));
    const shaped = (text: string) => font.layout(text).glyphs.reduce((sum, glyph) => sum + glyph.advanceWidth, 0);
    const letters = fontCharacters().map(code => String.fromCodePoint(code)).filter(letter => engine.formatName(letter) === letter);
    expect(letters.length).toBeGreaterThan(1000);
    const texts = ['f', 'ff', 'fff', 'ffff', 'Affi ffl', 'fi fl ft', 'Office staff', 'fſf', 'Γιώργος Steffan', '1. Иван ff', '(ff) Ω ff', ...Array.from({ length: Math.ceil(letters.length / 40) }, (_, part) => letters.slice(part * 40, part * 40 + 40).flatMap(letter => [letter, 'f', letter, 'f', 'f', 'i']).join(''))];
    for (const text of texts) expect(textWidth(text, font.unitsPerEm), text).toBe(shaped(text));
  });

  it('answers at once about the longest texts, because everybody else waits meanwhile', () => {
    const quick = (work: () => unknown) => { const start = performance.now(); work(); return performance.now() - start; };
    const letters = Array.from({ length: 50 }, (_, n) => blank({ key: 'k' + n, kind: n % 2 ? 'lines' : 'text', boxes: Array.from({ length: 10 }, () => ({ ...box, width: 500, height: 700 })) }));
    for (const text of ['王', 'ab ', 'f', '[U+', ' '])
      expect(quick(() => issues(() => engine.layoutValues(letters, Object.fromEntries(letters.map(({ key }) => [key, text.repeat(200 / text.length)])))))).toBeLessThan(1000);
    // A long text that fits everywhere takes its time in every place, so there is a limit for all of them together.
    const everywhere = (count: number) => [blank({ kind: 'lines', size: 6, boxes: Array.from({ length: count }, (_, n) => ({ page: n + 1, x: 0, y: 0, width: 790 - n / 10, height: 790 })) })];
    expect(quick(() => expect(engine.layoutValues(everywhere(10), { rent: 'i'.repeat(10_000) }).lines.length).toBeGreaterThan(100))).toBeLessThan(1000);
    expect(issues(() => engine.layoutValues(everywhere(11), { rent: 'i'.repeat(10_000) }))).toEqual([{ path: 'values.rent', message: expect.stringContaining('at most 100000 letters') }]);
    expect(issues(() => engine.layoutValues(everywhere(20), { rent: '王'.repeat(1000) }))[0]!.path).toBe('values.rent');
    // One signer whose name stands in two hundred boxes.
    const fields = Array.from({ length: 200 }, (_, n) => ({ signer: 'a', type: 'name' as const, page: 1, x: 10, y: 10, width: 200 + n / 10, height: 24 }));
    const pages = [{ widthPt: 600, heightPt: 800 }];
    for (const name of ['王 '.repeat(100).trim(), 'a '.repeat(100).trim(), 'f'.repeat(200)]) {
      expect(quick(() => issues(() => engine.assertPlacement(pages, { mode: 'fields', fields }, [{ key: 'a', name }]))), name).toBeLessThan(3000);
      expect(quick(() => issues(() => engine.assertTypedSignature(name, fields))), name).toBeLessThan(3000);
    }
  });
});

describe('boxes for blanks', () => {
  it('have to be on the page and large enough for their text', () => {
    const pages = [{ widthPt: 300, heightPt: 300 }];
    const wrong = (extra: Record<string, unknown>) => issues(() => engine.assertBlanks(pages, [blank(extra)]));
    expect(wrong({})).toEqual([]);
    expect(wrong({ boxes: [box, { ...box, page: 2 }] })).toEqual([{ path: 'blanks.0.boxes.1', message: 'The box for Rent on page 2 does not fit on its page' }]);
    expect(wrong({ boxes: [{ ...box, x: 101 }] })[0]!.path).toBe('blanks.0.boxes.0');
    expect(wrong({ boxes: [{ ...box, height: 13 }] })[0]!.message).toContain('too small for text of size 11');
    expect(wrong({ kind: 'date', boxes: [{ ...box, width: 60 }] })[0]!.message).toContain('too small for a date');
    for (const symbol of ['£', '€', 'EUR', 'kr.', 'CHF', 'R$', 'лв', 'US $']) expect(wrong({ kind: 'money', symbol }), symbol).toEqual([]);
    // Each of these would print another amount, or something that nobody can read.
    for (const symbol of ['王', '1', '-', '£-', '£1', '(', '.', '²', '5 £', '−']) expect(wrong({ kind: 'money', symbol })[0]?.path, symbol).toBe('blanks.0.symbol');
  });

  it('may cover lines of dots and underscores, but no words', async () => {
    const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([400, 400]);
    page.drawText('The rent is due every month', { x: 40, y: 320, size: 12, font });
    page.drawText('.'.repeat(60), { x: 40, y: 280, size: 12, font });
    page.drawText('Name: ____________________ and', { x: 40, y: 240, size: 12, font });
    page.drawText('DRAFT COPY ONLY', { x: 60, y: 20, size: 30, font, rotate: degrees(45) });
    const turned = pdf.addPage([400, 400]);
    turned.node.set(PDFName.of('UserUnit'), PDFNumber.of(2)); turned.setRotation(degrees(90));
    turned.drawText('Sideways words', { x: 100, y: 100, size: 12, font, rotate: degrees(90) });
    const { presented, presentedSha256, pages } = await engine.inspect(await pdf.save());
    const covered = (...boxes: object[]) => later(engine.assertNoWordsCovered(presented, presentedSha256, pages, [blank({ boxes: boxes.map(each => ({ ...box, ...each })) })]));
    expect(await covered({ y: 70 })).toEqual([{ path: 'blanks.0.boxes.0', message: 'The box for Rent covers words on page 1: “The rent is due every month”. Move it or make it smaller' }]);
    expect(await covered({ y: 104 }, { y: 144, x: 75 }, { y: 40 })).toEqual([]);
    // Slanted words count where they are, not in the whole square around them.
    expect(await covered({ x: 60, y: 240, width: 60 })).toEqual([]);
    expect((await covered({ x: 100, y: 310, width: 60 }))[0]?.message).toContain('DRAFT COPY ONLY');
    // Points from the corner that the reader sees, in the units of the page.
    expect((await covered({ page: 2, x: 200, y: 190 }))[0]?.message).toContain('Sideways words');
    expect(await covered({ page: 2, x: 200, y: 400 })).toEqual([]);
    await expect(engine.assertNoWordsCovered(presented, '0'.repeat(64), pages, [blank()])).rejects.toMatchObject({ code: 'document_unreadable' });
  }, 30_000);
});

it('prints in the same place on every kind of page, and the signer signs exactly that', async () => {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const [index, rotation] of [0, 90, 180, 270].entries()) {
    const page = pdf.addPage([400 + index * 20, 600]);
    page.drawText('Contract words', { x: 100, y: 500, size: 10, font });
    page.setCropBox(20, 40, 300 + index * 20, 500);
    page.setRotation(degrees(rotation));
    page.node.set(PDFName.of('UserUnit'), PDFNumber.of(2));
  }
  const input = await fixture(pdf), before = Buffer.from(input.presented);
  const blanks = [blank({ kind: 'lines', boxes: [1, 2, 3, 4].map(page => ({ ...box, page, height: 60 })) }), blank({ key: 'name', label: 'Name', boxes: [{ ...box, y: 200 }] }), blank({ key: 'empty', required: false })];
  const { lines } = engine.layoutValues(blanks, { rent: 'Flat 4\nBrückstraße 王', name: 'Zoë' });
  const filled = await engine.fill(input.presented, hash(input.presented), lines);
  expect(Buffer.from(input.presented).equals(before)).toBe(true);
  expect(filled.presentedSha256).toBe(hash(filled.presented));
  expect(filled.pages).toEqual((await engine.inspect(filled.presented)).pages);
  const placed = await marks(filled.presented);
  for (const page of placed) {
    expect(page.map(mark => mark.text)).toEqual(expect.arrayContaining(['Flat 4', 'Brückstraße [U+738B]', 'Contract words']));
    for (const [text, y] of [['Flat 4', 60 + 11 * 0.95], ['Brückstraße [U+738B]', 60 + 11 * 2.15]] as const)
      expect(page.find(mark => mark.text === text)).toEqual({ text, x: expect.closeTo(41), y: expect.closeTo(y), upright: true });
  }
  // The signer's own letters come from the same font and may not replace the ones that were filled in.
  Object.assign(input, { presented: filled.presented, presentedSha256: filled.presentedSha256, originalSha256: filled.presentedSha256,
    placement: { mode: 'fields', fields: [1, 2, 3, 4].map(page => ({ id: String(page), signerId: 'one', page, type: 'signature', x: 40, y: 260, width: 200, height: 40 })) } });
  input.evidence.find(event => event.type === 'created')!.template = { id: 'tpl_x', version: 3, values: { rent: 'Flat 4\nBrückstraße 王', name: 'Zoë' } };
  const sealed = await engine.seal(input);
  for (const [index, page] of (await marks(sealed.sealed)).entries()) {
    expect(page).toEqual(expect.arrayContaining(placed[index]!.map(mark => ({ ...mark, x: expect.closeTo(mark.x), y: expect.closeTo(mark.y) }))));
    expect(page.some(mark => mark.text === 'Épreuve')).toBe(true);
  }
  const certificate = (await marks(sealed.certificate)).flat().map(mark => mark.text).join(' ');
  expect(certificate).toContain('SHA-256 of the document that the service made from template tpl_x, version 3, and the texts filled in');
  expect(certificate).toContain('Filled in for rent, line 1: “Flat 4” Filled in for rent, line 2: “Brückstraße [U+738B]” Filled in for name: “Zoë”');
  expect(certificate).not.toMatch(/uploaded original/i);
  expect(certificate).not.toContain('exact original document');
  await expect(engine.fill(input.presented, '0'.repeat(64), [])).rejects.toMatchObject({ code: 'document_unreadable' });
  // Nothing to print is still a valid document.
  expect((await engine.fill(filled.presented, filled.presentedSha256, [])).pages).toEqual(filled.pages);
}, 60_000);
