import { expect, it } from 'vitest';
import { LIMITS } from '../../contract/index.js';
import { amountStyle, dateOrder, decodeTable, readAmount, readDate, readTable, spoiledCell, tableLimits, writeTable } from '../client/table.js';

/** The same sheet with two people, saved by Excel 16 with British dates as CSV UTF-8, as CSV in the old letters of Windows, and as Unicode text. */
const saved = {
  utf8: '77u/TmFtZSxFbWFpbCxBZGRyZXNzLEZpcnN0IGRheSxSZW50LFBob25lDQpab8OrIMOFbmdzdHLDtm0sem9lQGV4YW1wbGUuY29tLCJGbGF0IDQsICIiUm9zZSIiIEhvdXNlCk1haW4gU3RyZWV0IiwwMy8wMi8yMDI3LCIxLDI1MC41MCIsKzQ0IDIwIDc5NDYgMDAwMA0KQmVuIEV4YW1wbGUsYmVuQGV4YW1wbGUuY29tLDEyOyBIaWdoIFN0cmVldCwyNS8wMi8yMDI3LDk1MC4wMCw0NDc3MDA5MDAxMjMNCg==',
  windows: 'TmFtZSxFbWFpbCxBZGRyZXNzLEZpcnN0IGRheSxSZW50LFBob25lDQpab+sgxW5nc3Ry9m0sem9lQGV4YW1wbGUuY29tLCJGbGF0IDQsICIiUm9zZSIiIEhvdXNlCk1haW4gU3RyZWV0IiwwMy8wMi8yMDI3LCIxLDI1MC41MCIsKzQ0IDIwIDc5NDYgMDAwMA0KQmVuIEV4YW1wbGUsYmVuQGV4YW1wbGUuY29tLDEyOyBIaWdoIFN0cmVldCwyNS8wMi8yMDI3LDk1MC4wMCw0NDc3MDA5MDAxMjMNCg==',
  unicode: '//5OAGEAbQBlAAkARQBtAGEAaQBsAAkAQQBkAGQAcgBlAHMAcwAJAEYAaQByAHMAdAAgAGQAYQB5AAkAUgBlAG4AdAAJAFAAaABvAG4AZQANAAoAWgBvAOsAIADFAG4AZwBzAHQAcgD2AG0ACQB6AG8AZQBAAGUAeABhAG0AcABsAGUALgBjAG8AbQAJACIARgBsAGEAdAAgADQALAAgACIAIgBSAG8AcwBlACIAIgAgAEgAbwB1AHMAZQAKAE0AYQBpAG4AIABTAHQAcgBlAGUAdAAiAAkAMAAzAC8AMAAyAC8AMgAwADIANwAJACIAMQAsADIANQAwAC4ANQAwACIACQArADQANAAgADIAMAAgADcAOQA0ADYAIAAwADAAMAAwAA0ACgBCAGUAbgAgAEUAeABhAG0AcABsAGUACQBiAGUAbgBAAGUAeABhAG0AcABsAGUALgBjAG8AbQAJADEAMgA7ACAASABpAGcAaAAgAFMAdAByAGUAZQB0AAkAMgA1AC8AMAAyAC8AMgAwADIANwAJADkANQAwAC4AMAAwAAkANAA0ADcANwAwADAAOQAwADAAMQAyADMADQAKAA==',
};
const problem = (work: () => unknown) => { try { work(); } catch (error) { return [(error as Error).message, (error as { row?: number }).row]; } return undefined; };
const latin = (text: string) => Uint8Array.from(text, letter => letter.charCodeAt(0));

it('reads what Excel saves, in every one of its forms', () => {
  for (const [form, bytes] of Object.entries(saved)) {
    const { columns, rows, delimiter } = readTable(decodeTable(Buffer.from(bytes, 'base64')));
    expect(delimiter, form).toBe(form === 'unicode' ? '\t' : ',');
    expect(columns).toEqual(['Name', 'Email', 'Address', 'First day', 'Rent', 'Phone']);
    // The line break inside a cell does not count as a row.
    expect(rows).toEqual([
      { row: 2, cells: ['Zoë Ångström', 'zoe@example.com', 'Flat 4, "Rose" House\nMain Street', '03/02/2027', '1,250.50', '+44 20 7946 0000'] },
      { row: 3, cells: ['Ben Example', 'ben@example.com', '12; High Street', '25/02/2027', '950.00', '447700900123'] }]);
    const column = (at: number) => rows.map(({ cells }) => cells[at]!);
    expect([dateOrder(column(3)), amountStyle(column(4))]).toEqual(['dmy', 'point']);
    expect([readDate('03/02/2027', 'dmy').value, readAmount('1,250.50', 'point').value]).toEqual(['2027-02-03', '1250.50']);
  }
});

it('reads the tables of other countries, and the line that names the sign', () => {
  // As a German Excel saves it: semicolons, points in dates and a comma in amounts.
  const german = readTable(decodeTable(latin('Name;Stra\xdfe;Beginn;Miete\r\nJ\xf6rg M\xfcller;Hauptstr. 1, Hof;01.02.2027;1.250,50\r\nAnn;Weg 2;13.02.2027;950,00\r\n')));
  expect(german).toEqual({ delimiter: ';', columns: ['Name', 'Straße', 'Beginn', 'Miete'], rows: [{ row: 2, cells: ['Jörg Müller', 'Hauptstr. 1, Hof', '01.02.2027', '1.250,50'] }, { row: 3, cells: ['Ann', 'Weg 2', '13.02.2027', '950,00'] }] });
  expect([dateOrder(['01.02.2027', '13.02.2027']), amountStyle(['1.250,50', '950,00'])]).toEqual(['dmy', 'comma']);
  expect(dateOrder(['2/3/2027', '2/13/2027'])).toBe('mdy');
  expect(readTable('sep=;\r\na;b\r\n1,2;3\r\n')).toEqual({ delimiter: ';', columns: ['a', 'b'], rows: [{ row: 2, cells: ['1,2', '3'] }] });
  // One column, empty rows, rows that are shorter, and empty columns that spreadsheets leave behind.
  expect(readTable('Email\na@example.com\n\nb@example.com').rows.map(({ row, cells }) => [row, ...cells])).toEqual([[2, 'a@example.com'], [4, 'b@example.com']]);
  expect(readTable('a,,c,,\n1,2,3,,\n4\n,,,,\n')).toEqual({ delimiter: ',', columns: ['a', 'Column 2', 'c'], rows: [{ row: 2, cells: ['1', '2', '3'] }, { row: 3, cells: ['4', '', ''] }] });
});

it('refuses what is not a table or would put cells into the wrong column, with the row', () => {
  expect(problem(() => decodeTable(latin('PK\x03\x04...')))![0]).toMatch(/save it as CSV/);
  expect(problem(() => decodeTable(latin('%PDF\0\x01')))![0]).toMatch(/not a table/);
  expect(problem(() => readTable('\n\n'))![0]).toMatch(/empty/);
  expect(problem(() => readTable('a,b\n'))![0]).toMatch(/only one row/);
  // An address with a comma and without quotation marks.
  expect(problem(() => readTable('Name,Address,Rent\nAnn,Flat 1,900\nBen,Flat 2, Main Street,950'))).toEqual([expect.stringMatching(/4 cells.*3 columns/), 3]);
  expect(problem(() => readTable('a,b\n1,2\n"never,closed\n3,4'))).toEqual([expect.stringMatching(/never closed/), 3]);
  expect(problem(() => readTable('a,b\n1,"2"x\n'))).toEqual([expect.stringMatching(/goes on after/), 2]);
});

it('never keeps a page busy, whatever the file is', () => {
  const size = tableLimits.bytes, long = (part: string) => part.repeat(Math.floor(size / part.length));
  expect(problem(() => decodeTable(new Uint8Array(size + 1)))![0]).toMatch(/at most 5 MB/);
  const files = { quotes: long('"'), 'open quote': 'a,b\n"' + long('x').slice(9), 'quoted cells': long('"",'), empty: long('\n'), 'empty cells': long(',,,,\n'), commas: long(','), letters: long('x'), spaces: 'a\n' + long(' ').slice(9), rows: long('a,b\n'), doubled: 'a\n' + long('""""""\n').slice(9), returns: long('\r') };
  for (const [name, text] of Object.entries(files)) {
    const start = performance.now();
    expect(problem(() => readTable(text)), name).toBeDefined();
    // Two seconds are the limit, and the rest is for a busy computer.
    expect(performance.now() - start, name).toBeLessThan(4000);
  }
  // A computer so slow that every look at the clock is a tenth of a second later.
  let now = 0;
  expect(problem(() => readTable('a,b\n' + 'c,d\n'.repeat(499) + '\n'.repeat(1_000_000), () => now += 100))![0]).toMatch(/takes too long/);
  const wide = Array(200).fill('x').join(',') + '\n';
  expect(readTable(wide.repeat(501)).rows).toHaveLength(500);
  expect(problem(() => readTable(wide.repeat(502)))).toEqual([expect.stringMatching(/at most 500 rows/), 502]);
  expect(problem(() => readTable('x,' + wide + wide))).toEqual([expect.stringMatching(/at most 200 columns/), 1]);
  expect(problem(() => readTable('a\n' + 'x'.repeat(10_001)))).toEqual([expect.stringMatching(/more than 10000 characters/), 2]);
  expect(tableLimits.cellChars).toBe(LIMITS.valueChars);
  // The cells of a column, each as long as a cell may be.
  for (const hard of ['1' + ' '.repeat(9998) + 'x', "'".repeat(10_000), ' '.repeat(10_000), '1'.repeat(10_000), '1,'.repeat(5000), 'T'.repeat(10_000)]) {
    const cells = Array<string>(500).fill(hard), start = performance.now();
    dateOrder(cells); amountStyle(cells); cells.forEach(cell => { readDate(cell, 'dmy'); readAmount(cell, 'comma'); spoiledCell(cell); }); writeTable([cells]);
    expect(performance.now() - start, hard.slice(0, 3)).toBeLessThan(2000);
  }
}, 60_000);

/** A small row of numbers that is the same in every run. */
function dice(seed: number) { return (sides: number) => { seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0; return Math.floor(seed / 2 ** 32 * sides); }; }
it('reads back exactly what it wrote, in 2,000 tables of difficult cells', () => {
  const roll = dice(7), pieces = ['"', '""', ',', ';', '\t', '\n', ' ', "'", '=', '+', '-', '@', '＝', '\u200b', 'a', 'é', '漢', '🙂', '1', 'sep=;', '\u00a0', ''];
  for (let n = 0; n < 2000; n++) {
    const width = 1 + roll(6), delimiter = [',', ';', '\t'][roll(3)]!;
    const cell = () => Array.from({ length: roll(7) }, () => pieces[roll(pieces.length)]).join('');
    // The first cell has a letter, because rows without anything are left out.
    const rows = Array.from({ length: 1 + roll(8) }, () => Array.from({ length: width }, (_, at) => (at ? '' : 'x') + cell()));
    // Another person's spreadsheet may begin a cell with any of it, so the first letter is not always the same.
    for (const row of rows) if (roll(2)) row[0] = cell() + 'y';
    const names = Array.from({ length: width }, (_, at) => 'c' + at), read = readTable(writeTable([names, ...rows], delimiter));
    expect(read.columns).toEqual(names);
    expect(read.rows.map(({ cells }) => cells), JSON.stringify(rows)).toEqual(rows);
    if (width > 1) expect(read.delimiter).toBe(delimiter);
  }
});

it('gives no spreadsheet a formula to run', () => {
  const dangerous = ["=cmd|' /C calc'!A0", '+1', '-1', '@SUM(A1)', '\t=1', '\r=1', '\n=1', ' =1', '\u00a0=1', '\u200b=1', '\ufeff=1', '＝1', '＋1', '－1', '＠a', "'=1", "''=1"];
  for (const cell of dangerous) {
    const text = writeTable([['a'], [cell]], ';');
    expect(text.split('\r\n')[1], JSON.stringify(cell)).toMatch(/^"'/);
    // Taken away again when the corrected table comes back.
    expect(readTable(text).rows[0]!.cells[0]).toBe(cell.replace(/\r/g, '\n'));
  }
  // A spreadsheet that separates with something else cuts inside our cells. None of the pieces may begin with a sign, also behind quotes.
  for (const cell of ['x;=1+1;y', 'x\t=1', 'x\n-1', 'x; "=1+1"', 'x;;\u00a0+1', "x;'=1", 'a;=1;@b;c', 'x;\n=1']) {
    const text = writeTable([['a', 'b'], ['1', cell]]);
    for (const piece of text.slice(1).split(/[;\t\r\n]/)) expect(piece, JSON.stringify(cell)).not.toMatch(/^[\s"\u00a0]*[=+\-@]/);
    expect(readTable(text).rows[0]!.cells[1]).toBe(cell);
  }
  expect(writeTable([["O'Neill", "'80s", 'a=b', 950, null, 'a"b']])).toBe('\ufeff"O\'Neill","\'80s","a=b","950","","a""b"\r\n');
});

it('asks when nothing proves how dates and amounts are meant', () => {
  for (const [cells, order] of [[['03/02/2027'], 'either'], [['03/02/2027', '25/02/2027'], 'dmy'], [['03/02/2027', '02/25/2027'], 'mdy'], [['25/02/2027', '02/25/2027'], 'mixed'],
    [['2027-02-03', '03/03/2027', '', '3 February 2027', 'x'], 'same'], [['30/02/2027'], 'same']] as const) expect(dateOrder(cells), cells.join()).toBe(order);
  for (const [cells, style] of [[['1,250'], 'either'], [['1.125'], 'either'], [['1,250', '950.00'], 'point'], [['1.250', '1.250,50'], 'comma'], [['950', '1250'], 'same'], [['1,250,000'], 'point'], [["1'250.50"], 'point'], [['1 250,50'], 'comma'], [['1.50', '1,50'], 'mixed']] as const)
    expect(amountStyle(cells), cells.join()).toBe(style);
});

it('reads dates', () => {
  for (const [cell, dmy, mdy] of [['03/02/2027', '2027-02-03', '2027-03-02'], ['3.2.2027', '2027-02-03', '2027-03-02'], ['3. 2. 2027', '2027-02-03', '2027-03-02'], ['03-02-2027 00:00:00', '2027-02-03', '2027-03-02'], ['2027-02-03T00:00:00Z', '2027-02-03', '2027-02-03'],
    ['2027/2/3', '2027-02-03', '2027-02-03'], ['3-Feb-2027', '2027-02-03', '2027-02-03'], ['3 February 2027', '2027-02-03', '2027-02-03'], ['February 3, 2027', '2027-02-03', '2027-02-03'], ['29/02/2028', '2028-02-29', undefined]] as const)
    expect([readDate(cell, 'dmy').value, readDate(cell, 'mdy').value], cell).toEqual([dmy, mdy]);
  for (const [cell, words] of [['46055', /as a number/], ['03/02/27', /four digits/], ['3-Feb-27', /four digits/], ['29/02/2027', /exists/], ['03/02/2027 14:30', /exists/], ['3 Februar 2027', /exists/], ['########', /too narrow/], ['#REF!', /mistake/], ['', /exists/]] as const)
    expect(readDate(cell, 'dmy').problem, cell).toMatch(words);
});

it('reads amounts, and never changes one', () => {
  for (const [cell, style, value] of [['1,250.50', 'point', '1250.50'], ['1.250,50', 'comma', '1250.50'], ['1250', 'comma', '1250'], ['007', 'point', '7'], ['0.5', 'point', '0.5'], ['1 250 000,5', 'comma', '1250000.5'], ['1’250.50', 'point', '1250.50'], ['1,250', 'point', '1250']] as const)
    expect(readAmount(cell, style), cell).toEqual({ value });
  expect([readAmount('£1,250.50', 'point', '£').value, readAmount('1.250,50 €', 'comma', '€').value, readAmount('EUR 5', 'point', 'EUR').value]).toEqual(['1250.50', '1250.50', '5']);
  for (const [cell, style, symbol, words] of [['€950', 'point', '£', /has £ here, and the table has €/], ['£950', 'point', undefined, /no currency/], ['1,250', 'comma', undefined, /two digits/], ['1,2,3', 'point', undefined, /1,250\.50/], ['1.250.50', 'comma', undefined, /1\.250,50/],
    ['-5', 'point', undefined, /amount/], ['(5)', 'point', undefined, /amount/], ['£5£', 'point', '£', /amount/], ['1,2E+15', 'comma', undefined, /shortened/], ['12,50.00', 'point', undefined, /amount/]] as const)
    expect(readAmount(cell, style, symbol).problem, cell).toMatch(words);
  expect([spoiledCell('4,47701E+11'), spoiledCell('1E5'), spoiledCell('#1'), spoiledCell('Flat 3')]).toEqual([expect.stringMatching(/as text/), undefined, undefined, undefined]);
});
