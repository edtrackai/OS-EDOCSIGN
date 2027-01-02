import type { Batch, BatchRowView, CreateBatchInput, CreatedBatch, CreateRequestFromTemplateInput, ListBatchRowsQuery, OfficePerson, OfficeRole, Page, RequestStatus, TemplateUse } from './model.js';
import type { AccountTx, Caller, Job, PdfWork, RequestOrigin, SignInMethod } from './ports.js';
import type { ErrorCode, ErrorIssue } from './errors.js';

/** One template sent to many people. Each row of the table becomes one ordinary request. */
export interface StoredBatch {
  id: string;
  accountId: string;
  /** `checked` was prepared and not confirmed, and is deleted after a day. Only a `running` one makes documents. */
  state: 'checked' | 'running' | 'stopped' | 'finished';
  /** Every start and every stop begins a new one. Work that was queued in an earlier round does nothing. */
  round: number;
  /** Exactly this version, also when the template was changed or put away since. */
  template: TemplateUse;
  rows: number;
  /** SHA-256 of everything that was checked. The confirmation names it, so nothing else can be confirmed by mistake. */
  contentSha256: string;
  senderName: string;
  expiresInDays?: number;
  remindEveryDays?: number | null;
  /** Who prepared it. Nobody else can confirm it or let it go on. */
  preparedBy: BatchActor;
  /** The newest confirmation. Its key or person must still be allowed to send when a row is made, and the evidence of each request names it. */
  confirmed: (BatchActor & { at: string; ip: string | null; userAgent: string | null; agreedBy: string }) | null;
  /** The rows of which whoever prepared it was told that they had been sent before. */
  sentBefore: number[];
  /** Why no row can be made at the moment, since when, and when it is tried again. */
  waiting: { reason: ErrorCode; since: string; until: string } | null;
  /** Why the service stopped it by itself, or null when a person did. */
  stoppedFor: BatchStopReason | null;
  /** When it last stopped or finished. */
  endedAt: string | null;
  createdAt: string;
  /** Who started, stopped and continued it. The evidence of a request cannot hold that, because it is not about one request. */
  history: ({ action: 'confirmed' | 'stopped' | 'continued' | 'finished'; at: string } & Partial<BatchActor>)[];
}
export type BatchStopReason = ErrorCode | 'key_ended' | 'person_removed' | 'restored' | 'account_closed';
export interface BatchActor {
  apiKeyId: string | null;
  /** As in `Caller`. */
  keyAccountId?: string;
  person?: OfficePerson & { role: OfficeRole };
  signedInWith?: SignInMethod;
}

/** What one row adds to the template. Nothing of this is kept once the row became a request. */
export type BatchRowContent = Pick<CreateRequestFromTemplateInput, 'people' | 'values' | 'title' | 'message' | 'metadata'>;
export type BatchRowState = 'waiting' | 'sent' | 'failed';
export interface StoredBatchRow {
  /** Counted from 1. */
  row: number;
  state: BatchRowState;
  /** Also for a `waiting` row, when only its email is sent again. */
  requestId: string | null;
  reason: string | null;
  content: BatchRowContent | null;
}

/** Whether the key and the person behind the newest confirmation still count. Null for what is missing or says too little. */
export interface BatchStanding {
  key: { revokedAt: string | null; expiresAt: string | null } | null;
  member: { removedAt: string | null } | null;
}

export interface BatchTx {
  insertBatch(batch: StoredBatch, rows: { content: BatchRowContent; fingerprint: string }[]): Promise<void>;
  /** Refuses when this many batches of the account are being sent already. Until the transaction ends nobody else can start one. */
  assertBatchStart(maximum: number): Promise<void>;
  getBatch(id: string): Promise<StoredBatch | null>;
  /** Every change starts here. Waits longer than other locks, because a row that is just being made may have to save a large PDF. */
  lockBatch(id: string): Promise<StoredBatch | null>;
  updateBatch(batch: StoredBatch): Promise<void>;
  batchStanding(id: string): Promise<BatchStanding | null>;
  batchHasWork(id: string): Promise<boolean>;
  getBatchRow(batchId: string, row: number): Promise<StoredBatchRow | null>;
  nextBatchRow(batchId: string): Promise<number | null>;
  /** The texts are erased as soon as the row became a request. */
  endBatchRow(batchId: string, row: number, end: { state: 'sent'; requestId: string } | { state: 'failed'; reason: string }, now: string): Promise<void>;
  countBatchRows(batchId: string): Promise<Record<BatchRowState, number>>;
  /** In the order of the table, after this one. */
  listBatchRows(batchId: string, query: { status?: BatchRowState; after: number; limit: number }): Promise<BatchRowView[]>;
  /** The newest first, without those that nobody sent. Only the ones of this person, when one is named. */
  listBatches(query: { personId?: string; cursor?: string; limit: number }): Promise<{ batch: StoredBatch; counts: Record<BatchRowState, number> }[]>;
  listOfficeBatchRows(batchId: string): Promise<OfficeBatchRow[]>;
  /** Rows that failed wait again, and so do those whose invitation no mail server ever accepted. Returns how many. */
  retryBatchRows(batchId: string, now: string, leftOut?: readonly number[]): Promise<number>;
  /** What was used of the allowances of that day. */
  emailsUsed(day: string, addresses: readonly string[]): Promise<EmailsUsed>;
  /** Rows with one of these fingerprints that were sent since then or are in a running batch. Not when the email reached nobody. Only in batches of this person, when one is named, and not in `exceptBatchId`. */
  findSentRows(fingerprints: readonly string[], since: string, personId?: string, exceptBatchId?: string): Promise<{ fingerprint: string; at: string }[]>;
  /** Of the rows that never went out, or whose email could not be delivered. */
  listFingerprints(batchId: string): Promise<{ row: number; fingerprint: string }[]>;
}

/** Addresses are in small letters. */
export interface EmailsUsed { account: number; batches: number; reminders: number; addresses: ReadonlyMap<string, number> }

export interface PrepareBatchInput {
  /** What every row gets, over anything that it says itself. */
  common?: { title: string; message: string; metadata: Record<string, string> };
  template: { id: string; version?: number } | { reference: string; version?: number };
  senderName: string;
  expiresInDays?: number;
  remindEveryDays?: number | null;
  rows: readonly unknown[];
}
/** When a table has a mistake, nothing of it is stored. */
export type PreparedBatch = { batch: null; issues: ErrorIssue[]; issueCount: number; wrong: number[] } | {
  batch: StoredBatch;
  /** How many rows and emails go out on each day, when nothing else uses the allowances. The first one is today and can be empty. */
  days: { rows: number; emails: number }[];
  /** Addresses that are in more than one row. */
  repeated: { email: string; rows: number }[];
  /** Rows that the same people got in the last 30 days, or that wait in a running batch. Counted from 1. */
  sentBefore: { row: number; at: string }[];
}

/** A batch for the office screens. */
export interface OfficeBatch extends Batch {
  templateName: string;
  /** Only who prepared it can send it or let it go on. */
  mine: boolean;
  /** Null when other software did. */
  ownerName: string | null;
  contentSha256: string;
  history: { action: StoredBatch['history'][number]['action']; at: string; name: string | null }[];
}
export interface OfficeBatchRow {
  row: number;
  status: BatchRowState;
  requestId: string | null;
  /** Null without a request, also when it was deleted. */
  requestStatus: RequestStatus | null;
  reason: string | null;
  names: string[];
  signed: number;
  /** No mail server took the invitation, and the service does not try any more. "Send again" does. */
  undelivered: boolean;
  /** When these people got the same texts with another table since this one was checked. Null for a row that went out with an email that arrived, and while the batch is sending. */
  sentBefore: string | null;
  /** Only of a row that failed, so that it can be corrected and given again. */
  content: BatchRowContent | null;
}

/** What the check of a table found out. Only `BatchService` looks inside. */
export interface CheckedBatch { readonly batchRows: unknown }

/** An office sender reaches only their own batches, and everybody else's look as if they did not exist. */
export interface BatchService {
  /** For software: checks and sends in one call. The rows are checked outside of any transaction, and a mistake in one of them refuses all. */
  planSend(caller: Caller, input: CreateBatchInput, tx: AccountTx): Promise<PdfWork<CheckedBatch>>;
  send(caller: Caller, input: CreateBatchInput, origin: RequestOrigin, tx: AccountTx, checked: CheckedBatch): Promise<CreatedBatch>;
  /** The same answer, and nothing is stored. */
  checkOnly(caller: Caller, input: CreateBatchInput): Promise<CreatedBatch>;
  /** As software sees a batch. */
  view(caller: Caller, id: string): Promise<Batch>;
  listRows(caller: Caller, id: string, query: ListBatchRowsQuery): Promise<Page<BatchRowView>>;
  prepare(caller: Caller, input: PrepareBatchInput): Promise<PreparedBatch>;
  /** Only for whoever prepared it, and only with the fingerprint of what was checked. A second time it changes nothing. */
  confirm(caller: Caller, id: string, input: { contentSha256: string; confirmedBy: string }, origin: RequestOrigin): Promise<StoredBatch>;
  /** No further document is made once this has answered. What was sent stays valid. */
  stop(caller: Caller, id: string, origin: RequestOrigin): Promise<StoredBatch>;
  /** Tries what did not go out again, with a new confirmation by whoever prepared it. Never makes a second document for a row. Rows that
   * went out with another table since this one was checked are left out as `failed` with the reason `sent_before`, unless somebody wants them all the same. */
  continue(caller: Caller, id: string, input: { confirmedBy: string; evenIfSentBefore?: boolean }, origin: RequestOrigin): Promise<StoredBatch>;
  get(caller: Caller, id: string): Promise<{ batch: StoredBatch; counts: Record<BatchRowState, number> }>;

  /** For the office screens. */
  listForOffice(caller: Caller, cursor?: string): Promise<Page<OfficeBatch>>;
  getForOffice(caller: Caller, id: string): Promise<{ batch: OfficeBatch; rows: OfficeBatchRow[] }>;
  /** The finished PDF of one row that was not sent yet.. */
  look(caller: Caller, id: string, row: number, tx: AccountTx): Promise<() => Promise<Uint8Array>>;

  runRow(job: Extract<Job, { kind: 'send_batch_row' }>, signal?: AbortSignal, tries?: number): Promise<void>;
  /**
   * For a start that sends nothing, as after a restore. The database cannot know what went out after the backup, so nothing may go on by itself:
   * every running batch stops, and a person decides. Gives how many there were.
   */
  stopAll(): Promise<number>;
  /** Everything that runs in an account that was closed. */
  stopAccount(accountId: string): Promise<void>;
  /** Goes on with running batches that lost their job. Returns how many. */
  wakeIdle(limit: number): Promise<number>;
}
