import { answerLength, asksSigners, EsignError, LIMITS, longestAnswer, ValueTextSchema, type AnswerLine, type Blank, type ErrorIssue, type InputFieldInput, type PageInfo, type PreviewAnswersInput, type PrintedLine, type SealInput, type Values } from '../contract/index.js';
import { fixedLines, fontCharacters, layoutText, lineAscent, lineDescent, lineHeight, printable, textWidth } from './font-text.mjs';
import { boxFits } from './placement-check.mjs';

const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
let characters: Set<number> | undefined;
/** Exact text printed in a blank. Unlike names, it keeps symbols such as £ and +. */
export const formatValue = (text: string) => printable(text, characters ??= new Set(fontCharacters()));

function refuse(issues: ErrorIssue[]) {
  if (issues.length) throw new EsignError('invalid_request', { issues });
}

/** What can be checked before anything is filled in. Whether the boxes cover words of the PDF is checked on its own. */
export function assertBlanks(pages: PageInfo[], blanks: readonly (Blank | InputFieldInput)[], list = 'blanks'): void {
  const issues: ErrorIssue[] = [];
  for (const [index, { label, kind, size, symbol, boxes }] of blanks.entries()) {
    // A digit, a point or a minus in front of the amount would make it another amount.
    if (symbol !== undefined && (!/^(?:\p{L}|\p{Sc})(?:\p{L}|\p{Sc}|[ .](?=.))*\.?$/u.test(symbol) || formatValue(symbol) !== symbol.normalize('NFC')))
      issues.push({ path: `${list}.${index}.symbol`, message: `The symbol of ${label} has to be a currency sign or letters that can be printed, for example £ or EUR` });
    for (const [place, box] of boxes.entries()) {
      const where = { path: `${list}.${index}.boxes.${place}` }, on = `The box for ${label} on page ${box.page}`;
      if (!boxFits(pages[box.page - 1], box)) issues.push({ ...where, message: `${on} does not fit on its page` });
      else if (kind !== 'checkbox' && !fixedLines(kind === 'date' ? '30 September 2000' : '0', size, box, false))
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
const unknownKeys = (blanks: readonly { key: string }[], input: object, path = 'values.', message = 'The template has no blank with this key'): ErrorIssue[] =>
  Object.keys(input).filter((key) => !blanks.some((blank) => blank.key === key)).map((key) => ({ path: path + key, message }));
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
  const { issues, values, lines } = layout(blanks, input, 'values.');
  refuse([...unknownKeys(blanks, input), ...issues]);
  return { values: Object.fromEntries(values), lines };
}

const tooManyMarks = /\p{M}{31}/u;
/** In the form NFC one letter stands for at most this many UTF-16 units, such as ᾂ for α with three marks. */
const mostUnits = 4;

function layout(blanks: readonly (Blank & { maxLength?: number })[], input: Values, path: string) {
  const issues: ErrorIssue[] = [], lines: PrintedLine[] = [], values: [string, string][] = [];
  let left = LIMITS.printedChars;
  for (const { key, label, kind, required, size, symbol, maxLength, boxes } of blanks) {
    const wrong = (message: string) => { issues.push({ path: path + key, message }); };
    const given = Object.hasOwn(input, key) ? input[key]! : '', several = kind === 'lines';
    const tooLong = () => { wrong(`${label} can have at most ${maxLength} letters`); };
    // Putting thousands of accents on one letter in order takes seconds, and nobody else gets an answer meanwhile. So these two come before anything that does it.
    if (maxLength !== undefined && given.trim().length > mostUnits * maxLength) { tooLong(); continue; }
    if (tooManyMarks.test(given)) { wrong(`${label} has a letter with more than 30 accents or other marks`); continue; }
    // One typed letter can become three, and each of them can be printed as a code. The printed form is what the room was settled for.
    if (maxLength !== undefined && answerLength(given) > maxLength) { tooLong(); continue; }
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
  return { issues, values, lines };
}

type InitialsBox = { page: number; x: number; y: number; width: number; height: number };
/** Initials are refused when they cannot be printed: a small box full of codes says nothing. */
function initialsText(given: string): string | undefined {
  const text = given.trim().normalize('NFC');
  characters ??= new Set(fontCharacters());
  return [...text].length <= LIMITS.initials && /\p{L}/u.test(text) && printable(text, characters, true) === text ? text : undefined;
}
/** The first letters of the names, or nothing when they cannot be printed. */
export function proposeInitials(name: string): string | null {
  return initialsText([...name.normalize('NFC').matchAll(/(?<![\p{L}\p{M}'’])\p{L}/gu)].slice(0, LIMITS.initials).join('').toUpperCase()) ?? null;
}

/**
 * Reads what one signer filled in and works out every printed line, exactly as it will stand on the document.
 * It refuses nothing itself: what is right is laid out also when something else is wrong. `missing` says that
 * everything required has to be there. The answers have every key, also of what was left empty or not ticked.
 */
export function layoutAnswers(inputs: readonly Omit<InputFieldInput, 'signer'>[], initialsBoxes: readonly InitialsBox[], given: PreviewAnswersInput, missing: boolean) {
  const typed = given.answers ?? {}, path = 'answers.', lines: AnswerLine[] = [];
  const issues = unknownKeys(inputs, typed, path, 'Nobody asked this signer for an answer with this key');
  const answers = new Map<string, string | boolean>();
  for (const { key, label, kind, required } of inputs) {
    const answer = Object.hasOwn(typed, key) ? typed[key]! : undefined;
    answers.set(key, kind === 'checkbox' ? answer === true : '');
    const quoted = `“${label}”`;
    if (answer !== undefined && (typeof answer === 'boolean') !== (kind === 'checkbox')) issues.push({ path: path + key, message: `${quoted}: ${kind === 'checkbox' ? 'Send true or false' : 'Send a text'}` });
    else if (kind === 'checkbox' && required && missing && !answer) issues.push({ path: path + key, message: quoted + ' has to be ticked' });
  }
  const texts = inputs.flatMap(({ kind, required, maxLength, ...rest }) => kind === 'checkbox' ? []
    : [{ ...rest, label: `“${rest.label}”`, kind, required: required && missing, maxLength: longestAnswer({ kind, maxLength }) }]);
  const laid = layout(texts, Object.fromEntries(Object.entries(typed).filter((entry): entry is [string, string] => typeof entry[1] === 'string')), path);
  issues.push(...laid.issues.filter((issue) => !issues.some((other) => other.path === issue.path)));
  for (const [key, value] of laid.values) answers.set(key, value);
  lines.push(...laid.lines.map((line) => ({ ...line, width: textWidth(line.text, line.size) })));
  let initials: string | undefined;
  if (given.initials !== undefined && !initialsBoxes.length) issues.push({ path: 'initials', message: 'This signer has no box for initials' });
  else if (initialsBoxes.length && (missing || given.initials?.trim())) {
    initials = initialsText(given.initials ?? '');
    if (initials === undefined) issues.push({ path: 'initials', message: `Type your initials with 1 to ${LIMITS.initials} Latin, Greek or Cyrillic letters` });
    else for (const box of initialsBoxes) {
      // Five of the widest letters there are, such as Ǆ, can be too much for a small box.
      const laid = layoutText(initials, box);
      if (!laid) { issues.push({ path: 'initials', message: `Your initials are too wide for the box on page ${box.page}. Type fewer letters` }); break; }
      const first = laid.lines.length === 1 ? box.height * 0.75 : (box.height - laid.size * 2.5) / 2 + laid.size;
      laid.lines.forEach((text, index) => lines.push({ page: box.page, x: box.x, y: box.y + first + index * laid.size * lineHeight, size: laid.size, width: textWidth(text, laid.size), text }));
    }
  }
  return { answers: Object.fromEntries(answers), ...(initials === undefined ? {} : { initials }), lines, issues };
}

/**
 * For the sentences of the certificate only. A question or an answer could close the quotation marks around it and go on like a sentence
 * of the service. So every sign that looks like a curly double quotation mark, also two single ones, is printed as a plain one.
 */
const quotable = (text: string) => text.replace(/[\u201c-\u201f\u02ba\u02dd\u02ee\u2033\u2036\u275d\u275e\u2e42\u301d-\u301f\uff02]|[\u2018-\u201b\u02b9\u02bb-\u02bd\u2032\u2035]{2}/g, '"');

/** What the worker prints for the signers, and what the certificate says about it. */
export interface FilledIn {
  lines: PrintedLine[];
  crosses: InitialsBox[];
  /** Sentences for the certificate, for each signer. What somebody typed always stands in quotation marks. */
  sentences: Record<string, string[]>;
}
/** Lays out the recorded answers in the same way as on the signer's page. Undefined when nobody was asked for anything. */
export function filledIn({ placement, signers, evidence }: SealInput): FilledIn | undefined {
  if (placement.mode !== 'fields' || !asksSigners(placement)) return undefined;
  const all: FilledIn = { lines: [], crosses: [], sentences: {} };
  for (const { signerId } of signers) {
    const inputs = (placement.inputs ?? []).filter((input) => input.signerId === signerId), signature = evidence.find((event) => event.type === 'signed' && event.signerId === signerId)?.signature;
    const initialsBoxes = placement.fields.filter((field) => field.type === 'initials' && field.signerId === signerId);
    const { answers, initials, lines, issues } = layoutAnswers(inputs, initialsBoxes, { answers: signature?.answers, initials: signature?.initials }, true);
    // It was all checked when this person signed. If it is different now, no file is better than a wrong one.
    if (issues.length) throw new EsignError('internal_error');
    for (const { page, x, y, size, text } of lines) all.lines.push({ page, x, y, size, text });
    const sentences = initials === undefined ? [] : [`Initials typed: “${initials}”`];
    for (const input of inputs) {
      const answer = answers[input.key]!, asked = `“${quotable(input.label)}”`;
      if (answer === true) all.crosses.push(...input.boxes);
      if (typeof answer === 'boolean' || !answer) { sentences.push(`Filled in for ${asked}: ${answer === true ? 'ticked' : answer === false ? 'not ticked' : 'left empty'}`); continue; }
      const printed = input.kind === 'date' ? dateText(answer) : input.kind === 'money' ? moneyText(answer, input.symbol) : undefined;
      const typed = answer.split('\n');
      // The question stands there once. Repeated for every line of a long answer, it could make a certificate that is never finished.
      typed.forEach((line, index) => sentences.push(`${index ? `Line ${index + 1}` : `Filled in for ${asked}${typed.length > 1 ? ', line 1' : ''}`}: “${quotable(line)}”${printed ? `, printed as “${printed}”` : ''}`));
    }
    all.sentences[signerId] = sentences;
  }
  return all;
}
