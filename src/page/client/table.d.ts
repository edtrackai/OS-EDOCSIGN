export const tableLimits: { bytes: number; rows: number; columns: number; cellChars: number; milliseconds: number };
export class TableProblem extends Error { constructor(message: string, row?: number); row?: number }
export function decodeTable(bytes: Uint8Array): string;
export interface Table { columns: string[]; rows: { row: number; cells: string[] }[]; delimiter: string }
export function readTable(text: string, clock?: () => number): Table;
export function writeTable(rows: readonly (readonly unknown[])[], delimiter?: string): string;
export function spoiledCell(cell: string): string | undefined;
type Proof<T extends string> = T | 'either' | 'mixed' | 'same';
export function dateOrder(cells: readonly string[]): Proof<'dmy' | 'mdy'>;
export function amountStyle(cells: readonly string[]): Proof<'point' | 'comma'>;
type Read = { value: string; problem?: undefined } | { value?: undefined; problem: string };
export function readDate(cell: string, order: 'dmy' | 'mdy'): Read;
export function readAmount(cell: string, style: 'point' | 'comma', symbol?: string): Read;
