import type { CreateRequestFromTemplateInput, OfficePerson, OfficeRole, TemplateUse } from './model.js';
import type { SignInMethod } from './ports.js';
import type { ErrorCode } from './errors.js';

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
export type BatchStopReason = ErrorCode | 'key_ended' | 'person_removed';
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
  /** Refused when the account has too many that are not finished. */
  insertBatch(batch: StoredBatch, rows: { content: BatchRowContent; fingerprint: string }[], maximumOpen: number): Promise<void>;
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
  /** Rows that failed wait again, and so do those whose invitation no mail server ever accepted. Returns how many. */
  retryBatchRows(batchId: string, now: string): Promise<number>;
  /** Rows with one of these fingerprints that were sent since then or are in a running batch. */
  findSentRows(fingerprints: readonly string[], since: string): Promise<{ fingerprint: string; at: string }[]>;
}
