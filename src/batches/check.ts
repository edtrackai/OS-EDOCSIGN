import { setImmediate as nextTurn } from 'node:timers/promises';
import { z } from 'zod';
import { canonical } from '../canonical.js';
import { CreateRequestFromTemplateSchema, EsignError, LIMITS } from '../contract/index.js';
import { ENGLISH } from '../languages/index.js';
import { noLanguages, notSwitchedOn, type Languages } from '../languages/languages.js';
import type { EmailsUsed, ErrorIssue, PageInfo, PdfEngine, StoredTemplateVersion } from '../contract/index.js';

/** One template to many people. A batch is one table, and each of its rows becomes one document. */
export const BATCH_LIMITS = {
  rows: LIMITS.batchRows,
  /** An answer names at most this many mistakes, and says how many there are. */
  issues: 200,
  days: 7,
  /** How many batches of an account may be sending at the same time. */
  running: 10,
  /** Tables that are checked or sent in an hour, for an account through the API. Each one is up to 500 documents. */
  tablesPerHour: 60,
  /** The same for one person in the office screens. */
  tablesPerPerson: 20,
  /** A batch that could not send a single row for this long stops. */
  waitDays: 3,
  /** What the emails of batches and reminders leave of the allowance of one address, for what a person sends. */
  addressReserve: 4,
} as const;

const { people, values, title, message, metadata } = CreateRequestFromTemplateSchema.shape;
export const BatchRowSchema = z.object({ people, values, title, message, metadata }).strict();
export type BatchRow = z.infer<typeof BatchRowSchema>;

export interface RowCheck {
  /** The rows without a mistake, with their place in the table. */
  right: { index: number; row: BatchRow }[];
  wrong: number[];
  /** The first ones, with paths like `rows.13.values.rent`. */
  issues: ErrorIssue[];
  issueCount: number;
  /** Addresses that are in more than one row. This is no mistake. */
  repeated: { email: string; rows: number }[];
}

/** What people would get, without what only the connected software sees. The same letter in another language is no other letter. */
export const rowContent = ({ metadata: _metadata, ...row }: BatchRow) =>
  canonical({ ...row, people: row.people.map(({ language: _language, ...person }) => ({ ...person, email: person.email.toLowerCase() })).sort((a, b) => a.role < b.role ? -1 : 1) });

/**
 * Checks every row as it would be checked when its document is made, and stores nothing. Other calls are answered in
 * between. The same row twice is a mistake, because nobody wants the same letter twice.
 */
export async function checkRows({ made, pages, rows, pdf, languages = noLanguages }: {
  made: Pick<StoredTemplateVersion, 'roles' | 'blanks' | 'placement'>; pages: PageInfo[]; rows: readonly unknown[];
  pdf: Pick<PdfEngine, 'layoutValues' | 'assertPlacement'>; languages?: Languages;
}): Promise<RowCheck> {
  if (!rows.length || rows.length > BATCH_LIMITS.rows)
    throw new EsignError('invalid_request', { issues: [{ path: 'rows', message: `A batch needs 1 to ${BATCH_LIMITS.rows} rows` }] });
  const { placement } = made, result: RowCheck = { right: [], wrong: [], issues: [], issueCount: 0, repeated: [] };
  // Everything else about the boxes was checked when the template was saved.
  const nameBoxes = new Map(made.roles.map(({ key }) => [key, placement.mode === 'fields' ? placement.fields.filter((box) => box.type === 'name' && box.signer === key) : []]));
  const first = new Map<string, number>(), addresses = new Map<string, number>();

  function checkRow(given: unknown, index: number): ErrorIssue[] {
    const parsed = BatchRowSchema.safeParse(given);
    if (!parsed.success) return parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message }));
    const row = parsed.data, issues: ErrorIssue[] = [];
    const collect = (work: () => void, path?: string) => {
      try { work(); } catch (error) {
        if (!(error instanceof EsignError) || !error.issues) throw error;
        issues.push(...error.issues.map((issue) => path === undefined ? issue : { ...issue, path }));
      }
    };
    for (const [at, { role, name, language }] of row.people.entries()) {
      const boxes = nameBoxes.get(role), path = `people.${at}.`;
      if (language !== undefined && language !== ENGLISH && !languages.has(language)) issues.push({ path: path + 'language', message: notSwitchedOn(languages) });
      if (!boxes) { issues.push({ path: path + 'role', message: 'The template has no role with this key' }); continue; }
      if (row.people.findIndex((other) => other.role === role) !== at) issues.push({ path: path + 'role', message: 'Each role can have only one person' });
      if (placement.mode === 'signature_page') collect(() => pdf.assertPlacement(pages, placement, [{ key: role, name }]), path + 'name');
      else if (boxes.length) collect(() => pdf.assertPlacement(pages, { mode: 'fields', fields: boxes }, [{ key: role, name }]), path + 'name');
    }
    for (const { key, label } of made.roles) if (!row.people.some(({ role }) => role === key)) issues.push({ path: 'people', message: `Nobody was named for ${label} (${key})` });
    collect(() => {
      const laid = pdf.layoutValues(made.blanks ?? [], row.values ?? {}).values;
      if (made.blanks?.length) row.values = laid; else delete row.values;
    });
    if (issues.length) return issues;
    const all = rowContent(row) + canonical(row.metadata), earlier = first.get(all);
    if (earlier !== undefined) return [{ path: '', message: `The same row is there already, as rows.${earlier}` }];
    first.set(all, index);
    for (const email of new Set(row.people.map((person) => person.email.toLowerCase()))) addresses.set(email, (addresses.get(email) ?? 0) + 1);
    result.right.push({ index, row });
    return issues;
  }

  let since = performance.now();
  for (const [index, given] of rows.entries()) {
    const issues = checkRow(given, index);
    if (issues.length) result.wrong.push(index);
    result.issueCount += issues.length;
    for (const { path, message } of issues.slice(0, BATCH_LIMITS.issues - result.issues.length)) result.issues.push({ path: `rows.${index}${path && '.' + path}`, message });
    if (performance.now() - since > 10) { await nextTurn(); since = performance.now(); }
  }
  result.repeated = [...addresses].filter(([, count]) => count > 1).map(([email, count]) => ({ email, rows: count })).sort((a, b) => b.rows - a.rows);
  return result;
}

/**
 * How many of an account's emails of one day may be batches, and how many may be reminders. Together they always leave a
 * quarter for what a person sends, and a batch that takes days leaves something for the reminders of each day.
 */
export function emailShares(accountLimit: number) {
  return { batches: Math.floor(accountLimit / 2), reminders: Math.floor(accountLimit / 2), together: Math.floor(accountLimit * 3 / 4), address: LIMITS.emailsPerRecipientPerDay - BATCH_LIMITS.addressReserve };
}
export type EmailPlan = { days: { rows: number; emails: number }[]; refused?: undefined }
  | { refused: 'allowance' | 'address'; row: number } | { refused: 'days'; needed: number };
/**
 * On which day each row goes out, in the order of the table, when nothing else uses the allowances. A document needs the
 * emails for all of its people at once, as everywhere. The first day can be empty.
 */
export function planEmails(recipients: readonly (readonly string[])[], accountLimit: number, used: EmailsUsed): EmailPlan {
  const shares = emailShares(accountLimit);
  let free = Math.min(shares.batches - used.batches, shares.together - used.batches - used.reminders, accountLimit - used.account);
  let addresses = new Map(used.addresses), fresh = false;
  const days = [{ rows: 0, emails: 0 }];
  for (const [row, emails] of recipients.entries()) {
    const counts = new Map<string, number>();
    for (const email of emails) counts.set(email.toLowerCase(), (counts.get(email.toLowerCase()) ?? 0) + 1);
    for (;;) {
      const address = [...counts].some(([email, count]) => (addresses.get(email) ?? 0) + count > shares.address);
      if (emails.length <= free && !address) break;
      if (fresh) return { refused: address ? 'address' : 'allowance', row };
      free = Math.min(shares.batches, shares.together); addresses = new Map(); fresh = true;
      days.push({ rows: 0, emails: 0 });
    }
    for (const [email, count] of counts) addresses.set(email, (addresses.get(email) ?? 0) + count);
    free -= emails.length; fresh = false;
    const today = days.at(-1)!;
    today.rows++; today.emails += emails.length;
  }
  return days.length > BATCH_LIMITS.days ? { refused: 'days', needed: days.length } : { days };
}

/** The room that the documents take while they are being signed, as the store counts it. A PDF that was filled in is a new one for each row. */
export function storageNeeded({ rows, signers, pdfBytes, filled }: { rows: number; signers: number; pdfBytes: number; filled: boolean }): number {
  return rows * ((filled ? pdfBytes : 0) + pdfBytes + 1_048_576 + 1_572_864 * signers);
}
