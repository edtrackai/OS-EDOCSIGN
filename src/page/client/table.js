// Reads and writes tables as spreadsheets save them (CSV), or as they paste them. Nothing here touches the page, and nothing is guessed.
export const tableLimits = { bytes: 5 * 1024 * 1024, rows: 500, columns: 200, cellChars: 10_000, milliseconds: 2000 };

/** Something the person has to do something about. `row` is counted as the spreadsheet does. */
export class TableProblem extends Error {
  constructor(message, row) { super(message); this.row = row; }
}
const sizeText = `This file is too large. A table can have at most ${tableLimits.bytes / 1024 / 1024} MB.`;

/** The text of a file. Its first rows have to be shown, because nothing in an old CSV file says which letters it means. */
export function decodeTable(bytes) {
  if (bytes.length > tableLimits.bytes) throw new TableProblem(sizeText);
  const starts = (...start) => start.every((byte, at) => bytes[at] === byte);
  if (starts(0x50, 0x4b, 3, 4) || starts(0xd0, 0xcf, 0x11, 0xe0)) throw new TableProblem('This is a spreadsheet file. Open it, save it as CSV (the best is “CSV UTF-8”), and choose that file.');
  const wide = starts(0xff, 0xfe) ? 'utf-16le' : starts(0xfe, 0xff) ? 'utf-16be' : undefined;
  let text;
  try { text = new TextDecoder(wide ?? 'utf-8', { fatal: true }).decode(bytes); }
  catch {
    if (wide) throw new TableProblem('This file is damaged. Save the table again as CSV UTF-8.');
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  if (text.includes('\0')) throw new TableProblem('This file is not a table. Save the table as CSV UTF-8, and choose that file.');
  return text;
}

/**
 * Goes through the text once. Ends at the first limit, so that no file can keep the page busy.
 * Gives every row with its number in the spreadsheet, also the empty ones.
 */
function* readRows(text, delimiter, inTime) {
  let row = 1, cells = [], cell = '', at = 0;
  const end = () => {
    if (cell.length > tableLimits.cellChars) throw new TableProblem(`A cell has more than ${tableLimits.cellChars} characters.`, row);
    if (cells.push(cell) > tableLimits.columns) throw new TableProblem(`A table can have at most ${tableLimits.columns} columns.`, row);
    cell = '';
  };
  while (at < text.length) {
    inTime();
    if (text[at] === '"') {
      // Until the quote that is not doubled.
      for (let from = at + 1; ; from = at) {
        inTime();
        at = text.indexOf('"', from);
        if (at < 0 || cell.length + at - from > tableLimits.cellChars) throw new TableProblem('A quotation mark (") at the start of a cell is never closed.', row);
        cell += text.slice(from, at);
        if (text[++at] !== '"') break;
        cell += '"'; at++;
      }
      cell = cell.replace(/\r\n?/g, '\n');
      if (at < text.length && text[at] !== delimiter && text[at] !== '\n' && text[at] !== '\r')
        throw new TableProblem('A cell goes on after its closing quotation mark ("). Save the table again from your spreadsheet.', row);
    } else {
      const from = at;
      while (at < text.length && text[at] !== delimiter && text[at] !== '\n' && text[at] !== '\r') {
        if (++at - from > tableLimits.cellChars) break;
      }
      cell = text.slice(from, at);
    }
    end();
    if (at >= text.length) { yield { row, cells }; return; }
    if (text[at] === delimiter) { if (++at < text.length) continue; end(); yield { row, cells }; return; }
    at += text[at] === '\r' && text[at + 1] === '\n' ? 2 : 1;
    yield { row, cells };
    cells = []; row++;
  }
}
const isEmpty = ({ cells }) => cells.every(cell => !cell.trim());

/** The sign that cuts the first rows into the same number of cells, and into the most of them. */
function findDelimiter(text, inTime) {
  let best = { delimiter: ',', same: false, columns: 1 };
  for (const delimiter of ['\t', ';', ',']) {
    const counts = [];
    try {
      for (const each of readRows(text, delimiter, inTime)) { if (!isEmpty(each)) counts.push(each.cells.length); if (counts.length === 20) break; }
    } catch (error) { if (!(error instanceof TableProblem) || error.late) throw error; }
    const columns = counts[0] ?? 1, same = columns > 1 && counts.every(count => count === columns);
    if (same === best.same ? columns > best.columns : same) best = { delimiter, same, columns };
  }
  return best.delimiter;
}

/**
 * The table with the names of its columns and every row that has something in it. `clock` is there for tests.
 * A row with more cells than names is refused: that is what a comma without quotation marks looks like, and every later cell would be in the wrong column.
 */
export function readTable(text, clock = () => performance.now()) {
  if (text.length > tableLimits.bytes) throw new TableProblem(sizeText);
  const until = clock() + tableLimits.milliseconds;
  let steps = 0;
  const inTime = () => {
    if (steps++ % 1000 === 0 && clock() > until) throw Object.assign(new TableProblem('This table takes too long to read. Save it again from your spreadsheet, with only the rows and columns that you need.'), { late: true });
  };
  text = text.replace(/^\ufeff/, '');
  // Excel understands this first line, and does not show it as a row.
  const said = /^"?sep=([,;\t])"?\r?\n/i.exec(text);
  if (said) text = text.slice(said[0].length);
  const delimiter = said?.[1] ?? findDelimiter(text, inTime);
  let columns;
  const rows = [];
  for (const { row, cells } of readRows(text, delimiter, inTime)) {
    if (isEmpty({ cells })) continue;
    if (!columns) {
      while (!cells.at(-1).trim()) cells.pop();
      columns = cells.map((name, index) => readCell(name).trim() || 'Column ' + (index + 1));
      continue;
    }
    while (cells.length > columns.length && !cells.at(-1).trim()) cells.pop();
    if (cells.length > columns.length) throw new TableProblem(`This row has ${cells.length} cells, but only ${columns.length} columns have a name in the first row.`, row);
    if (rows.length === tableLimits.rows) throw new TableProblem(`A table can have at most ${tableLimits.rows} rows. Divide it into smaller ones.`, row);
    while (cells.length < columns.length) cells.push('');
    rows.push({ row, cells: cells.map(readCell) });
  }
  if (!columns) throw new TableProblem('This table is empty.');
  if (!rows.length) throw new TableProblem('This table has only one row. The first row has the names of the columns, and the people start in the second.');
  return { columns, rows, delimiter };
}

// A spreadsheet runs a cell that starts like this as a formula, also behind spaces. The wide signs are for Chinese and Japanese ones.
const formula = /^'*(?:[\t\r\n]|[\s\p{Cf}]*[=+\-@＝＋－＠])/u;
// A spreadsheet that separates with semicolons or tabs cuts our cells there, and runs what then stands in front. A comma cuts nothing, because every cell has its quotes.
const inner = `('*(?:[^\\S\\t\\r\\n]|[\\p{Cf}"])*[=+\\-@＝＋－＠])`, inside = new RegExp('([;\\t\\r\\n])' + inner, 'gu'), insideAgain = new RegExp("([;\\t\\r\\n])'" + inner, 'gu');
const protect = cell => { const text = cell.replace(inside, "$1'$2"); return formula.test(text) ? "'" + text : text; };
/** Takes away exactly the apostrophes that `writeTable` put in. */
const readCell = cell => (cell.startsWith("'") && formula.test(cell) ? cell.slice(1) : cell).replace(insideAgain, '$1$2');
/** A table for a spreadsheet, as the text of a file. Every table that leaves here goes through this. */
export function writeTable(rows, delimiter = ',') {
  return '\ufeff' + rows.map(cells => cells.map(cell => '"' + protect(String(cell ?? '')).replaceAll('"', '""') + '"').join(delimiter) + '\r\n').join('');
}

/** What a spreadsheet shows or saves instead of the text that somebody typed, or undefined. */
export function spoiledCell(cell) {
  const text = cell.trim();
  if (/^#+$/.test(text)) return 'The column was too narrow when the table was saved. Make it wider and save again';
  if (/^#(?:REF|N\/A|VALUE|NAME|DIV\/0|NUM|NULL|BEZUG|NV|WERT|ZAHL)[!?]?$/i.test(text)) return 'The formula in this cell has a mistake';
  if (/^-?\d[.,]\d+E[+-]\d{2,3}$/i.test(text)) return 'The spreadsheet shortened this number. Format the column as text and type the number again';
  return undefined;
}

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function realDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return year >= 1000 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : undefined;
}
// Spreadsheets add a time of midnight to some dates.
const midnight = /[T ]+0{1,2}:00(?::00(?:\.0+)?)?Z?$/;
/** Longer texts are no date and no amount, and the patterns below would take long to say so. */
const shortEnough = cell => cell.trim().length <= 40;
function dateReadings(cell) {
  if (!shortEnough(cell)) return {};
  const text = cell.trim().replace(midnight, '');
  const plain = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(text);
  if (plain) { const date = realDate(+plain[1], +plain[3], +plain[4]); return { dmy: date, mdy: date }; }
  const worded = /^(\d{1,2})(?:\. ?|[ -])([a-z]{3,9})\.?[ -](\d{4})$/i.exec(text) ?? /^([a-z]{3,9})\.? (\d{1,2}),? (\d{4})$/i.exec(text);
  if (worded) {
    const [day, name] = /^\d/.test(worded[1]) ? [worded[1], worded[2]] : [worded[2], worded[1]];
    const month = months.findIndex(each => each === name.toLowerCase() || each.slice(0, 3) === name.toLowerCase()) + 1;
    const date = month ? realDate(+worded[3], month, +day) : undefined;
    return { dmy: date, mdy: date };
  }
  const [, first, , second, year] = /^(\d{1,2})([-/. ])(\d{1,2})\2(\d{4})$/.exec(text.replace(/\. /g, '.')) ?? [];
  return year ? { dmy: realDate(+year, +second, +first), mdy: realDate(+year, +first, +second) } : {};
}
/** What the cells of a column say about the two ways to read them: one of the two, 'either' (ask), 'mixed' (both are needed), or 'same' when it makes no difference. */
function proven(cells, readings, [one, other]) {
  let first = false, second = false, open = false;
  for (const cell of cells) {
    const { [one]: a, [other]: b } = readings(cell);
    if (a !== undefined && b !== undefined) open ||= a !== b;
    else if (a !== undefined) first = true;
    else if (b !== undefined) second = true;
  }
  return first && second ? 'mixed' : first ? one : second ? other : open ? 'either' : 'same';
}
/** 'dmy' or 'mdy' when one cell proves it. Otherwise see `proven`. */
export const dateOrder = cells => proven(cells, dateReadings, ['dmy', 'mdy']);
/** The date as 2027-01-31, or a `problem` in words. */
export function readDate(cell, order) {
  const value = dateReadings(cell)[order];
  if (value) return { value };
  return { problem: spoiledCell(cell) ?? (/^\d{5}(?:[.,]\d+)?$/.test(cell.trim()) ? 'The spreadsheet saved this date as a number. Format the column as a date and save again'
    : /^\d{1,2}[-/. ](?:\d{1,2}|[a-z]{3,9})[-/. ]\d{2}$/i.test(cell.trim()) ? 'Write the year with four digits' : 'This is not a date that exists, for example 31 January 2027') };
}

const mark = '(?:\\p{Sc}|[A-Z]{3}|[A-Z]{1,2}\\p{Sc})';
const marked = new RegExp(`^(?:(${mark})\\s*)?(\\d[\\d.,'’\\s]*)(?:\\s*(${mark}))?$`, 'u');
function amountParts(cell) {
  const [, before, digits, after] = shortEnough(cell) && marked.exec(cell.trim()) || [];
  return digits === undefined || (before && after) ? undefined : { symbol: before ?? after, digits: digits.trim().replace(/\s/g, ' ').replaceAll('’', "'") };
}
const shapes = {
  point: /^(?:\d{1,3}(?:([, '])\d{3})(?:\1\d{3})*|\d+)(?:\.(\d+))?$/,
  comma: /^(?:\d{1,3}(?:([. '])\d{3})(?:\1\d{3})*|\d+)(?:,(\d+))?$/,
};
function amountReadings(cell) {
  const digits = amountParts(cell)?.digits;
  if (digits === undefined) return {};
  const read = style => {
    const found = shapes[style].exec(digits);
    if (!found) return undefined;
    const part = found[2], whole = (part === undefined ? digits : digits.slice(0, -part.length - 1)).replace(/\D/g, '').replace(/^0+(?=\d)/, '');
    return whole + (part === undefined ? '' : '.' + part);
  };
  return { point: read('point'), comma: read('comma') };
}
/** 'point' for 1,250.50 and 'comma' for 1.250,50 when one cell proves it. 1,250 alone proves nothing. Otherwise see `proven`. */
export const amountStyle = cells => proven(cells, amountReadings, ['point', 'comma']);
/** The amount as 1250.50, or a `problem` in words. `symbol` is printed by the blank, so another one in the table means another amount. */
export function readAmount(cell, style, symbol) {
  const value = amountReadings(cell)[style], own = amountParts(cell)?.symbol;
  if (value === undefined) return { problem: spoiledCell(cell) ?? `This is not an amount like ${style === 'comma' ? '1.250,50' : '1,250.50'}` };
  if (own !== undefined && own !== symbol?.trim()) return { problem: symbol ? `The document has ${symbol.trim()} here, and the table has ${own}` : `The document has no currency here, and the table has ${own}. Take it out of the table` };
  if (/\.\d{3}/.test(value)) return { problem: 'An amount can have at most two digits for the pennies or cents' };
  return { value };
}
