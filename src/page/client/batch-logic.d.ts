import type { OfficeBatch, OfficeBatchRow, Template } from '../../contract/index.js';
import type { Table } from './table.js';
export interface BatchField { id: string; role?: string; part?: 'name' | 'email' | 'language'; blank?: string; kind: string; label: string; required?: boolean; symbol?: string; languages?: Language[] }
interface Language { code: string; name: string }
export interface Choice { column?: number; same?: string; empty?: boolean; way?: string }
type Choices = Record<string, Choice>;
type Rows = Table['rows'];
interface Problem { row: number; field: string; text: string }
export function fieldsOf(template: Pick<Template, 'roles' | 'blanks'>, languages?: Language[]): BatchField[];
export function emptyTable(fields: BatchField[]): string;
export function findColumns(fields: BatchField[], columns: string[]): Choices;
export function wayOf(field: BatchField, choice: Choice, rows: Rows): string | undefined;
export const ways: { date: Record<'dmy' | 'mdy', string>; money: Record<'point' | 'comma', string> };
export function readCell(field: BatchField, cell: string, way?: string): { value?: string; problem?: string };
export function printed(field: Pick<BatchField, 'kind' | 'symbol'>, value: string): string;
export function missingChoice(fields: BatchField[], choices: Choices, rows: Rows): { field: BatchField; message: string; same?: boolean; way?: boolean } | undefined;
export function rowsFor(fields: BatchField[], choices: Choices, rows: Rows, leftOut?: Set<number>): { rows: { people: { role: string; name: string; email: string; language?: string }[]; values?: Record<string, string> }[]; numbers: number[]; problems: Problem[] };
export function problemsOf(issues: { path: string; message: string }[], numbers: number[], fields: BatchField[], problems?: Problem[]): { row: number; text: string }[];
export function documentsText(count: number): string;
export function daysText(days: { rows: number; emails: number }[], until: string): string;
export function emailsText(days: { rows: number; emails: number }[], people: number, ordered: boolean): string;
export function stateOf(row: Pick<OfficeBatchRow, 'status' | 'undelivered' | 'requestStatus'>, running: boolean): string;
export function stateName(state: string): string;
export function countStates(rows: OfficeBatchRow[], running: boolean): { state: string; count: number }[];
export function sendAgain(rows: OfficeBatchRow[]): number;
export function reasonText(code: string): string;
export function whyNot(row: Pick<OfficeBatchRow, 'status' | 'reason'>): string;
export function shortText(batch: Pick<OfficeBatch, 'status' | 'waiting'>, rows: OfficeBatchRow[]): string;
export function batchText(batch: Pick<OfficeBatch, 'status' | 'waiting' | 'stoppedFor'>, time: (instant: string) => string): string;
export function listTable(rows: OfficeBatchRow[], running?: boolean): string;
export function failedTable(rows: OfficeBatchRow[], fields: BatchField[]): string;
