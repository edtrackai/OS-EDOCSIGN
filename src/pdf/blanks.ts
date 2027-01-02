import { EsignError, LIMITS, ValueTextSchema, type Blank, type ErrorIssue, type PageInfo, type PrintedLine, type Values } from '../contract/index.js';
import { fixedLines, fontCharacters, lineAscent, lineDescent, lineHeight, printable } from './font-text.mjs';
import { boxFits } from './placement-check.mjs';

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
let characters: Set<number> | undefined;
/** Exact text printed in a blank. Unlike names, it keeps symbols such as £ and +. */
export const formatValue = (text: string) => printable(text, characters ??= new Set(fontCharacters()));

function refuse(issues: ErrorIssue[]) {
  if (issues.length) throw new EsignError('invalid_request', { issues });
}

/** What can be checked before anything is filled in. Whether the boxes cover words of the PDF is checked on its own. */
export function assertBlanks(pages: PageInfo[], blanks: readonly Blank[]): void {
  const issues: ErrorIssue[] = [];
  for (const [index, { label, kind, size, symbol, boxes }] of blanks.entries()) {
    // A digit, a point or a minus in front of the amount would make it another amount.
    if (symbol !== undefined && (!/^(?:\p{L}|\p{Sc})(?:\p{L}|\p{Sc}|[ .](?=.))*\.?$/u.test(symbol) || formatValue(symbol) !== symbol.normalize('NFC')))
      issues.push({ path: `blanks.${index}.symbol`, message: `The symbol of ${label} has to be a currency sign or letters that can be printed, for example £ or EUR` });
    for (const [place, box] of boxes.entries()) {
      const where = { path: `blanks.${index}.boxes.${place}` }, on = `The box for ${label} on page ${box.page}`;
      if (!boxFits(pages[box.page - 1], box)) issues.push({ ...where, message: `${on} does not fit on its page` });
      else if (!fixedLines(kind === 'date' ? '30 September 2000' : '0', size, box, false))
        issues.push({ ...where, message: `${on} is too small for ${kind === 'date' ? 'a date' : 'text'} of size ${size}. Make the box larger or the text smaller` });
    }
  }
  refuse(issues);
}

function dateText(value: string): string | undefined {
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) ?? [];
  const date = new Date(value + 'T00:00:00Z');
  if (!year || Number(year) < 1000 || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) return undefined;
  return `${Number(day)} ${months[Number(month) - 1]} ${year}`;
}
/** The amount stays text all the way, so nothing is rounded. */
function moneyText(value: string, symbol = ''): string | undefined {
  const [, whole, part] = /^(0|[1-9]\d{0,11})(?:\.(\d{1,2}))?$/.exec(value) ?? [];
  if (!whole) return undefined;
  return symbol + (/\p{L}$/u.test(symbol) ? ' ' : '') + whole.replace(/\B(?=(?:\d{3})+$)/g, ',') + (part ? '.' + part.padEnd(2, '0') : '');
}

const dateHint = ': Give a date that exists, as year, month and day, for example 2027-01-31';
const moneyHint = ': Write the amount with digits only and a point before the pennies or cents, for example 1250.50';
const unknownKeys = (blanks: readonly Blank[], input: Values): ErrorIssue[] => Object.keys(input).filter((key) => !blanks.some((blank) => blank.key === key))
  .map((key) => ({ path: 'values.' + key, message: 'The template has no blank with this key' }));
/** What only a mistake in the connecting software can cause. Everything else is for the person who fills in the form. */
export function assertValueFormats(blanks: readonly Blank[], input: Values): void {
  refuse([...unknownKeys(blanks, input), ...blanks.flatMap(({ key, label, kind }) => {
    const value = Object.hasOwn(input, key) ? input[key]!.trim() : '';
    return value && kind === 'date' && !dateText(value) ? [{ path: 'values.' + key, message: label + dateHint }]
      : value && kind === 'money' && !moneyText(value) ? [{ path: 'values.' + key, message: label + moneyHint }] : [];
  })]);
}

/**
 * Reads what was filled in and works out every printed line. The service alone decides whether a text fits.
 * Refuses with the path `values.<key>`, and leaves empty texts out of the result.
 */
export function layoutValues(blanks: readonly Blank[], input: Values): { values: Values; lines: PrintedLine[] } {
  const issues = unknownKeys(blanks, input), lines: PrintedLine[] = [], values: [string, string][] = [];
  let left = LIMITS.printedChars;
  for (const { key, label, kind, required, size, symbol, boxes } of blanks) {
    const wrong = (message: string) => { issues.push({ path: 'values.' + key, message }); };
    const given = Object.hasOwn(input, key) ? input[key]! : '', several = kind === 'lines';
    const checked = (several ? ValueTextSchema.lines : ValueTextSchema.line).safeParse(several ? given.replace(/\r\n?/g, '\n').replaceAll('\t', ' ') : given);
    if (!checked.success) { wrong(`${label}: ${several ? 'Use plain text' : 'Use plain text on one line'}`); continue; }
    const value = checked.data;
    if (!value) { if (required) wrong(`${label} has to be filled in`); continue; }
    const text = kind === 'date' ? dateText(value) : kind === 'money' ? moneyText(value, symbol) : value;
    if (text === undefined) {
      wrong(label + (kind === 'date' ? dateHint : moneyHint));
      continue;
    }
    values.push([key, value]);
    const printed = text.split('\n').map(formatValue).join('\n');
    if ((left -= printed.length * boxes.length) < 0) {
      wrong(`Everything that is printed can have at most ${LIMITS.printedChars} letters, counted in every place. Make the text for ${label} shorter`);
      continue;
    }
    for (const box of boxes) {
      const laid = fixedLines(printed, size, box, several);
      if (!laid) { wrong(`The text for ${label} does not fit in its place on the document. Make it shorter`); break; }
      // One line stands at the bottom of its box, where a dotted line usually is. More lines start at the top.
      const first = several ? box.y + size * lineAscent : box.y + box.height - size * lineDescent;
      laid.forEach((line, index) => { if (line) lines.push({ page: box.page, x: box.x + 1, y: first + index * size * lineHeight, size, text: line }); });
    }
  }
  refuse(issues);
  return { values: Object.fromEntries(values), lines };
}
