/**
 * The seams between the parts of the service. Each part is built against these
 * interfaces only, so parts can be written, tested and replaced on their own.
 */
import type {
  AccountStanding, CloseAccountInput, EraseAccountInput,
  AccountLanguage, AgreedView, ChooseLanguageInput, SaveAccountLanguageInput,
  AccountLook,
  ApiScope,
  CreateRequestFromTemplateInput,
  CreateSignatureRequestInput,
  CreateTemplateInput,
  AnswerLine,
  AnswersPreview,
  InputFieldInput,
  PreviewAnswersInput,
  CreateWebhookEndpointInput,
  DeclineInput,
  Document,
  EvidenceEvent,
  IdKind,
  ListRequestsQuery,
  MadeCredential,
  MemberInput,
  Look,
  SaveLookInput,
  ConfirmOfficeSessionsInput,
  CreateOfficeSessionInput,
  CustomerAccount,
  Blank,
  OfficeDraftInput,
  OfficePerson,
  OfficePlacementView,
  OfficeRequest,
  OfficeRole,
  OfficeSendInput,
  OfficeSessionLink,
  OfficeStart,
  OfficeStartForm,
  StoredOfficeStart,
  OfficeTemplate,
  OfficeTemplateDraftInput,
  OfficeView,
  Page,
  PageInfo,
  Placement,
  PlacementInput,
  PlacementSession,
  PlacementView,
  FilesView,
  SignedFile,
  ProofKey,
  RotateWebhookSecretInput,
  RequestFile,
  SignatureMethod,
  SignatureRequest,
  SigningView,
  SigningOutcome,
  SavePlacementInput,
  SaveTemplateInput,
  SubmitSignatureInput,
  Template,
  TemplateSummary,
  TemplateRecord,
  TemplateUse,
  Values,
  WebhookEndpoint,
  WebhookEvent,
  UsedCredential,
} from './model.js';
import type { BatchRowContent, BatchTx, StoredBatch } from './batches.js';

// --- basics ----------------------------------------------------------------

export interface Clock {
  now(): Date;
}

export interface IdGenerator {
  next(kind: IdKind): string;
}

/** Structured logs. Never pass tokens, API keys, signature images or document bytes. */
export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** The reserved idempotency key and answer status committed with a document upload. */
/**
 * Immutable file bytes, kept apart per account. `put` is create-only: storing different bytes
 * under a used key must throw, and storing the same bytes again must succeed.
 */
export interface BlobStore {
  put(accountId: string, key: string, bytes: Uint8Array): Promise<void>;
  /** Null when this account has nothing under the key. */
  get(accountId: string, key: string, maxBytes?: number): Promise<Uint8Array | null>;
  size(accountId: string, key: string): Promise<number | null>;
  /** Zero-based range of at most 512 KiB. Each read releases its connection before returning. */
  readRange(accountId: string, key: string, offset: number, length: number): Promise<Uint8Array | null>;
  /** Atomically check stored and reserved bytes and save the two files, document record and reserved answer together. Zero disables the limit. */
  putDocumentUpload(document: StoredDocument, files: readonly { key: string; bytes: Uint8Array }[], limitBytes: number, answer?: UploadAnswer): Promise<Document | void>;
}

export interface EmailMessage {
  /** Stable across retries, so a mail provider can drop duplicates. For an invitation it includes the link generation. */
  messageId: string;
  to: { name: string; email: string };
  subject: string;
  text: string;
  html: string;
  /** The logo of the sender, which `html` shows as `cid:` with the `logoCid` of this message. It travels inside the email, because mail programs block pictures from elsewhere. */
  logo?: Uint8Array;
}

export interface Mailer {
  /** Resolves when the message is accepted. Rejects when it should be retried. */
  send(message: EmailMessage, signal?: AbortSignal): Promise<void>;
}

// --- who is calling ----------------------------------------------------------

/** Built only by the API-key check or the office-session check. Every account-owned read or write takes `accountId` from here. */
export interface Caller {
  accountId: string;
  /** Null for a person who signed in to the service itself. */
  apiKeyId: string | null;
  /** How that person signed in. */
  signedInWith?: SignInMethod;
  signInId?: string;
  scopes: readonly ApiScope[];
  /** The account the key itself belongs to, when a product's key acts in a customer's account. */
  keyAccountId?: string;
  /**
   * The office user, when one is acting. A `sender` may only use records they made:
   * everything else looks the same as a record that does not exist.
   */
  person?: OfficePerson & { role: OfficeRole };
  /** The session of that person. */
  sessionId?: string;
}

/** Network facts recorded in the evidence trail, taken from the connection and never from the body. */
export interface RequestOrigin {
  ip: string | null;
  userAgent: string | null;
}

// --- stored records ------------------------------------------------------------

export interface StoredAccount {
  id: string;
  name: string;
  createdAt: string;
  /** For the people who sign. Absent for English. */
  language?: string;
}

export interface StoredApiKey {
  id: string;
  accountId: string;
  label: string;
  /** SHA-256 of the full key. The key itself is shown once and never stored. */
  keyHash: string;
  scopes: ApiScope[];
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface StoredDocument extends Document {
  accountId: string;
  /** Exact original upload, retained for independent verification. */
  blobKey: string;
  /** Clean, immutable PDF used for every reading, placement and sealing operation. */
  presentedBlobKey: string;
  /** The office user who uploaded it. Absent when other software did. */
  ownerId?: string;
  /** The service made this PDF by filling in a template. Both blob keys are then the same. */
  filled?: TemplateRecord;
}

export interface StoredSignature {
  method: SignatureMethod;
  typedName: string | null;
  /** Blob key of the drawn PNG. */
  imageBlobKey: string | null;
}

/**
 * A signer's link token is HMAC-SHA256 of `{requestId}.{signerId}.{linkGeneration}`
 * under a key only the service holds, as base64url. Sending the same invitation
 * again therefore gives the same link, so a retried or dropped email can never leave
 * a signer with a dead one. A resend adds 1 to the generation, which replaces the link.
 */
export interface StoredSignerSecret {
  signerId: string;
  linkGeneration: number;
  /** SHA-256 of the live link token, or null when no link is live. */
  tokenHash: string | null;
  /** Hash of the newest signing link, for outcome access only, even after the link stops being live. */
  outcomeTokenHash: string | null;
  /** The last generation whose email was accepted. 0 means this person was never contacted. */
  sentGeneration: number;
  signature: StoredSignature | null;
  /** SHA-256 of the base64url HMAC-SHA256 token of {requestId}.{signerId}.files under the link key. */
  filesTokenHash: string | null;
  /** 90 days from completion, or null before completion. */
  filesTokenExpiresAt: string | null;
  /**
   * The truth about this person's reminders. Absent when there never were any. `nextAt` is null whenever none is planned, and
   * belongs to the live link: a new link clears it until its own email is accepted. `sent` counts what the mail server accepted, `tries` every
   * email that was handed to it. Neither ever starts again.
   */
  reminder?: { sent: number; tries: number; nextAt: string | null };
}

export interface StoredRequest {
  accountId: string;
  /** The office user who made it. Absent when other software did. */
  owner?: OfficePerson;
  /** The account's name when it was sent, for the certificate. Absent for a draft and for requests from before version 0.3. */
  accountName?: string;
  /** Made from what an office session was opened with. A correction keeps it, so the same button finds the newest one. */
  startKey?: string;
  /** As it is stored, without `reminders`. Those are worked out from the fields below each time. */
  request: SignatureRequest;
  /** Absent when reminders were never asked for, null when they were stopped. */
  remindEveryDays?: number | null;
  /** The earliest `nextAt` of all signers, for the regular look at what is due. The store writes it. */
  remindAt?: string;
  /** The batch that made it, and which of its rows this is. */
  batch?: { id: string; row: number; rows: number; confirmedAt: string };
  signerSecrets: StoredSignerSecret[];
  placementRevision: number;
  placementTokenHash: string | null;
  /** Idle deadline, capped at 12 hours after creation. */
  placementTokenExpiresAt: string | null;
  /** Creation time of this placement session, used to enforce its absolute lifetime. */
  placementTokenCreatedAt: string | null;
  sealedBlobKey: string | null;
  certificateBlobKey: string | null;
  /** Exact JSON text of the detached proof, hashed as UTF-8 bytes. Null until completion. */
  proof: string | null;
}

export interface StoredTemplate extends TemplateSummary {
  accountId: string;
}

/** Permanent: the database refuses to change or delete it. */
export interface StoredTemplateVersion extends Pick<Template, 'name' | 'version' | 'savedAt' | 'documentId' | 'title' | 'message' | 'expiresInDays' | 'remindEveryDays' | 'roles' | 'placement' | 'blanks'> {
  accountId: string;
  templateId: string;
  /** Who saved it. Only the id of an office user, because a version can never be erased. */
  apiKeyId: string | null;
  personId?: string;
}

/** One opening of the office screens by one person. Neither the code nor the token is stored, only their SHA-256. */
interface OfficeSessionRecord {
  id: string;
  accountId: string;
  person: OfficePerson;
  role: OfficeRole;
  metadata: Record<string, string>;
  /** What the connecting software filled in. Erased when the draft is made and when the session ends. */
  start?: StoredOfficeStart;
  /** The same for the same person, `start` and `metadata`. It is a hash, and stays when `start` is erased. */
  startKey?: string;
  codeHash: string;
  codeExpiresAt: string;
  createdAt: string;
  /** Null until the code is used, which can happen once. */
  tokenHash: string | null;
  startedAt: string | null;
  lastUsedAt: string | null;
  endedAt: string | null;
  /** Only when the connecting software promised to confirm it. Counts from the opening, and then from each confirmation. */
  confirmEveryMinutes?: number;
  confirmedAt?: string;
}
/** Opened by connected software. */
export interface KeyOfficeSession extends OfficeSessionRecord {
  /** The key that vouched for the person. Revoking it ends the session. */
  apiKeyId: string;
  /** Where that key is kept, when it is not in this account: a product's key acting for a customer. */
  keyAccountId?: string;
  signInId?: undefined;
}
/** Opened by a person who signed in to the service itself. */
export interface MemberOfficeSession extends OfficeSessionRecord {
  apiKeyId?: undefined;
  keyAccountId?: undefined;
  /** The sign-in that it belongs to. The session ends with it. */
  signInId: string;
}
/** What a person used to sign in to the service itself. */
export type SignInMethod = 'email_code' | 'passkey';

/** A person who signs in to the service itself. The row stays when the person is removed, and the same address added again is a new person. */
export interface StoredMember {
  id: string;
  accountId: string;
  name: string;
  /** In lower case. It never changes. */
  email: string;
  role: OfficeRole;
  addedAt: string;
  removedAt: string | null;
  /** Lets a manager set up a device. Only an HMAC of the code, and gone once it was used. */
  setup: { codeHash: string; expiresAt: string; triesLeft: number } | null;
  /** When this manager last got the email that says to use the device. */
  noticeAt?: string;
}
export interface StoredSignInCode {
  id: string;
  accountId: string;
  memberId: string;
  /** HMAC of the address and the code together. The code itself is only in the email. */
  codeHash: string;
  createdAt: string;
  /** `refused` when the mail server did not take it. Such a code does not count towards the limit. */
  delivery: 'sending' | 'accepted' | 'refused';
  /** Used, or ended with the others of this person. */
  endedAt: string | null;
}
/** One sign-in of one person. Office sessions are opened from it and end with it. */
export interface StoredSignIn {
  id: string;
  accountId: string;
  memberId: string;
  /** `set_up` is a manager after the code from the email. It allows setting up a device and nothing else. */
  stage: 'signed_in' | 'set_up';
  method: SignInMethod;
  /** SHA-256 of what the cookie holds. */
  tokenHash: string;
  createdAt: string;
  lastUsedAt: string;
  /** When the device last confirmed the person, for changes of people. */
  confirmedAt: string | null;
  endedAt: string | null;
}
export interface StoredPasskey {
  id: string;
  accountId: string;
  memberId: string;
  credentialId: string;
  /** SPKI in base64. */
  publicKey: string;
  createdAt: string;
  removedAt: string | null;
}
/** One line of the permanent record of people. `by` is null for a command on the server. */
export interface MemberChange {
  id: string;
  accountId: string;
  occurredAt: string;
  action: 'added' | 'removed' | 'role_changed' | 'new_device' | 'device_set_up';
  member: { id: string; name: string; email: string; role: OfficeRole };
  by: { id: string; name: string; email: string } | null;
  ip: string | null;
  userAgent: string | null;
}
/** Where a record is. Everything else is read inside `forAccount`. */
export interface Whereabouts { accountId: string; id: string }

/** Every session comes from a key or from a member, and is refused when it is not clear from which. */
export type StoredOfficeSession = KeyOfficeSession | MemberOfficeSession;

/** A session with the state of what it depends on. `null` means that it was not found, and then the session is refused. */
export interface FoundOfficeSession {
  session: StoredOfficeSession;
  key: { revokedAt: string | null; expiresAt: string | null } | null;
  member: Pick<StoredMember, 'role' | 'removedAt'> | null;
  signIn: Omit<StoredSignIn, 'tokenHash'> | null;
  closed: boolean;
}

export interface StoredWebhookEndpoint extends WebhookEndpoint {
  accountId: string;
  /** Encrypted at rest with the service's own key. */
  secretCiphertext: string;
  /** Kept valid for a short overlap after a rotation. */
  previousSecretCiphertext: string | null;
  previousSecretExpiresAt: string | null;
}

/**
 * Work written in the same transaction as the change that caused it, then done by
 * the worker. This is what stops a crash from losing an email or a webhook.
 */
export type Job =
  /** The worker works out the link when it sends, so no plaintext token is ever stored. A stale generation is skipped. */
  | { kind: 'invite_signer'; accountId: string; requestId: string; signerId: string; linkGeneration: number }
  /** Always due at once. It only sends when everything in it still equals the signer's stored record, so an old or a second one does nothing. */
  | { kind: 'remind_signer'; accountId: string; requestId: string; signerId: string; linkGeneration: number; number: number; dueAt: string }
  /** One job for each person, so a retry never emails the others again. Only for people who were contacted. */
  | { kind: 'notify_outcome'; accountId: string; requestId: string; signerId: string }
  | { kind: 'finalise_request'; accountId: string; requestId: string }
  /** The same for a request with something that signers fill in. Versions before 0.8.0 would leave that out, and they never take a job with a name that they do not know. */
  | { kind: 'finalise_with_answers'; accountId: string; requestId: string }
  /** The next row of a batch. There is one for each running batch, and one from an earlier round does nothing. */
  | { kind: 'send_batch_row'; accountId: string; batchId: string; row: number; round: number }
  | { kind: 'fan_out_event'; accountId: string; event: WebhookEvent }
  | { kind: 'deliver_event'; accountId: string; deliveryId: string; endpointId: string; event: WebhookEvent };

export type FinaliseJob = Extract<Job, { kind: 'finalise_request' | 'finalise_with_answers' }>;

export const JOB_ATTEMPT_LIMITS = { ordinary: 8, delivery: 10 } as const;

/** Total elapsed handler time, including queueing for external work. */
export const JOB_MAX_RUNTIME_SECONDS = {
  // One recipient, SMTP setup and multiple command/response phases.
  invite_signer: 180,
  remind_signer: 180,
  notify_outcome: 180,
  // A 25 MiB presented PDF, up to twenty signature images, PDF queue and sealing,
  // file writes and the completion transaction on a busy machine.
  finalise_request: 900,
  finalise_with_answers: 900,
  // One filled-in PDF, which may have to wait for the PDF queue, and the transaction that sends it.
  send_batch_row: 300,
  // Up to twenty endpoints, each with several transactional statements.
  fan_out_event: 180,
  // Ten-second network budget plus the endpoint reads and signing preparation.
  deliver_event: 60,
} as const satisfies Record<Job['kind'], number>;

export interface ClaimedJob {
  id: string;
  job: Job;
  /** Strictly increasing lease identity, including after an operator requeues a failure. */
  attempt: number;
  /** Number of actual execution attempts since the last operator requeue. */
  tries: number;
  /** The last execution attempt already ended without a result. Only terminal failure remains. */
  exhausted: boolean;
}

export interface UploadAnswer {
  key: string;
  fingerprint: string;
  status: number;
  owner: string;
}

export interface IdempotencyRecord {
  owner?: string;
  /** SHA-256 of the method, path and body, to catch a key reused for something else. */
  fingerprint: string;
  /** Null while the first request is still running. */
  response: { status: number; body: unknown } | null;
}

// --- storage ---------------------------------------------------------------------

/** An account that was closed. The row stays after the erase and has nothing about a person. */
export interface StoredClosure {
  accountId: string;
  /** The account of the software whose customer it is. */
  productId: string | null;
  closedAt: string;
  /** The id of a key, or `operator`. */
  closedBy: string;
  requests: CloseAccountInput['requests'];
  /** Batches and sessions ended, and with `cancel` every request that was out. */
  settled: boolean;
  /** Requests that were cancelled because of it. */
  cancelled: number;
  eraseAt: string | null;
  eraseStarted: boolean;
  documents: number | null;
  erasedAt: string | null;
  /** Set by a restore: an erase that has to be asked for again, or an account that was erased before the restore. */
  held: 'planned' | 'erased' | null;
}
export type AccountSummary = Pick<AccountStanding, 'fileLinksUntil' | 'lastSentAt' | 'documents'> & { finished: number; open: number };
export interface ClosureTx {
  getClosure(): Promise<StoredClosure | null>;
  /** Stays true until the transaction ends. */
  isOpen(): Promise<boolean>;
  closeAccount(requests: CloseAccountInput['requests'], by: string): Promise<'closed' | 'product' | 'missing'>;
  /** How many requests the closure had cancelled. Null when it is not closed, or when its erase has begun. Nothing is cancelled any more after it. */
  reopenAccount(evenErased: boolean): Promise<number | null>;
  /** One more request was cancelled because of the closure. */
  countCancelled(): Promise<void>;
  planErase(input: { name: string; by: string; days: number; endFileLinks: boolean }): Promise<'planned' | 'open' | 'erased' | 'name' | 'product' | 'requests'>;
  /** Only this closure, not one that came after it. */
  settleClosure(closure: Pick<StoredClosure, 'requests' | 'closedAt'>): Promise<void>;
  /** Emails about the end of a document that nobody got yet. */
  countNotices(): Promise<number>;
  summariseAccount(): Promise<AccountSummary>;
  /** Every office session, sign-in and code of the account. */
  endAllAccess(now: string): Promise<void>;
  listUnfinished(limit: number): Promise<string[]>;
  listRunning(): Promise<string[]>;
}

/** Closing, opening again and erasing. `by` is the product's key or the operator. Everything can be repeated. */
export interface AccountService {
  find(caller: Caller, reference: string): Promise<AccountStanding>;
  close(caller: Caller, reference: string, input: CloseAccountInput): Promise<AccountStanding>;
  reopen(caller: Caller, reference: string): Promise<AccountStanding>;
  erase(caller: Caller, reference: string, input: EraseAccountInput): Promise<AccountStanding>;
  isClosed(accountId: string): Promise<boolean>;
  forOperator: {
    find(accountId: string): Promise<AccountStanding>;
    close(accountId: string, input: CloseAccountInput): Promise<AccountStanding>;
    reopen(accountId: string): Promise<AccountStanding>;
    erase(accountId: string, input: Omit<EraseAccountInput, 'accountId'> & { days: number }): Promise<AccountStanding>;
  };
  /** Goes on with what closed accounts still need. True when there is more to do at once. */
  work(signal?: AbortSignal): Promise<boolean>;
}

/**
 * One account's data. Everything inside one `forAccount` call commits together or
 * not at all.
 *
 * No method takes an account id, so no caller can ask for somebody else's record:
 * it looks the same as one that does not exist. Writing a record whose `accountId`
 * is different must throw. The database enforces the same rule itself, so a wrong
 * query still cannot cross accounts.
 */
export interface AccountTx extends MemberTx, BatchTx, ClosureTx {
  getAccount(): Promise<StoredAccount>;
  renameAccount(name: string): Promise<void>;
  /** Null for English. */
  saveAccountLanguage(language: string | null): Promise<void>;
  /** Without the picture, which is only read when somebody asks for it. */
  getLook(): Promise<StoredLook | null>;
  saveAccentColor(accentColor: string | null, apiKeyId: string | null): Promise<void>;
  saveLogo(logo: RedrawnLogo | null, apiKeyId: string | null): Promise<void>;
  readLogo(): Promise<Uint8Array | null>;
  /** The id of the customer's account this account's software calls `reference`. */
  findCustomer(reference: string): Promise<string | null>;
  /** The other way round. */
  findReference(customerId: string): Promise<string | null>;
  /** Makes `account` for the reference, unless another call was first. Returns the id of the one that counts. */
  addCustomer(reference: string, account: StoredAccount): Promise<string>;
  insertApiKey(key: StoredApiKey): Promise<void>;
  revokeApiKey(apiKeyId: string, revokedAt: string): Promise<boolean>;

  insertDocument(document: StoredDocument): Promise<void>;
  /** With its file, in this transaction. Follow it with `assertRequestCapacity`, which then counts the file too. */
  insertFilledDocument(filled: FilledDocument): Promise<void>;
  getDocument(documentId: string): Promise<StoredDocument | null>;

  /** Checks stored bytes and reservations for sent, unfinished requests, plus this presented file and 1 MiB. Holds the account's admission lock until commit. Zero disables the limit. */
  assertRequestCapacity(presentedBlobKey: string, limitBytes: number): Promise<void>;
  /** Everything that counts for the storage limit, with what unfinished requests have reserved. */
  storageUsed(): Promise<number>;
  insertRequest(record: StoredRequest): Promise<void>;
  getRequest(requestId: string): Promise<StoredRequest | null>;
  /** Locks the row until the transaction ends. Every state change starts here. */
  lockRequest(requestId: string): Promise<StoredRequest | null>;
  updateRequest(record: StoredRequest): Promise<void>;
  /** Newest first. */
  listRequests(query: ListRequestsQuery): Promise<Page<SignatureRequest>>;
  /** The same list with the stored records. With `ownerId`, only what that office user made. */
  listStoredRequests(query: ListRequestsQuery, ownerId: string | null): Promise<Page<StoredRequest>>;

  /** By name. At most `LIMITS.templates`. */
  listTemplates(): Promise<StoredTemplate[]>;
  /** With `lock`, until the transaction ends: `use` keeps it from being put away, `change` also keeps others from saving. */
  getTemplate(by: { id: string } | { reference: string }, lock?: 'use' | 'change'): Promise<StoredTemplate | null>;
  getTemplateVersion(use: TemplateUse): Promise<StoredTemplateVersion | null>;
  /** Throws `template_limit` or `template_reference_used`. */
  insertTemplate(template: StoredTemplate): Promise<void>;
  updateTemplate(template: StoredTemplate): Promise<void>;
  /** There is no update or delete for a version, on purpose. Throws `not_found` when its document was deleted. */
  insertTemplateVersion(version: StoredTemplateVersion): Promise<void>;

  insertOfficeSession(session: StoredOfficeSession): Promise<void>;
  /** Uses up the code. False when it was already used or the session ended, so only one caller can win. */
  startOfficeSession(sessionId: string, tokenHash: string, now: string): Promise<boolean>;
  touchOfficeSession(sessionId: string, now: string): Promise<void>;
  endOfficeSession(sessionId: string, now: string): Promise<void>;
  /** What the session was opened with. Nobody else can use or erase it until this transaction ends. Null once it was used or the session ended. */
  lockOfficeStart(sessionId: string): Promise<StoredOfficeStart | null>;
  /** Erases it, in the transaction that makes the draft. */
  eraseOfficeStart(sessionId: string): Promise<void>;
  /** Ends every open session and unused link of one person. Returns how many. */
  /** With `except`, sessions in that role go on. */
  endOfficeSessionsOf(personId: string, now: string, except?: OfficeRole): Promise<number>;

  /** Only open sessions that this key made and that did not run out yet. Returns how many. */
  confirmOfficeSessionsOf(input: ConfirmOfficeSessionsInput & { apiKeyId: string; now: string }): Promise<number>;

  /** There is no update or delete for evidence, on purpose. */
  appendEvidence(requestId: string, event: EvidenceEvent): Promise<void>;
  /** Oldest first. */
  listEvidence(requestId: string): Promise<EvidenceEvent[]>;

  insertWebhookEndpoint(endpoint: StoredWebhookEndpoint): Promise<void>;
  getWebhookEndpoint(endpointId: string): Promise<StoredWebhookEndpoint | null>;
  /** Locks the row until the transaction ends. Rotation starts here. */
  lockWebhookEndpoint(endpointId: string): Promise<StoredWebhookEndpoint | null>;
  listWebhookEndpoints(): Promise<StoredWebhookEndpoint[]>;
  updateWebhookEndpoint(endpoint: StoredWebhookEndpoint): Promise<void>;
  deleteWebhookEndpoint(endpointId: string): Promise<boolean>;

  enqueue(job: Job, runAt?: string): Promise<void>;

  /**
   * Records the key if it is new and returns null. Otherwise returns what is stored. A record
   * that still has no response after 10 minutes belongs to a crashed request: take it over and
   * return null, unless its fingerprint is different. Supply a unique owner when the reservation
   * spans transactions; completion and abandonment must use that same owner.
   */
  beginIdempotent(key: string, fingerprint: string, now: string, owner?: string): Promise<IdempotencyRecord | null>;
  finishIdempotent(key: string, response: { status: number; body: unknown }, owner?: string): Promise<void>;
  /** The newest request for the same start. Takes the place of an earlier answer, and gives the reservation of a slower one up. */
  pointStart(startKey: string, requestId: string, now: string): Promise<void>;
  findStarted(startKey: string): Promise<string | null>;
  /** Frees only an unanswered reservation belonging to this owner. */
  abandonIdempotent(key: string, owner?: string): Promise<void>;
}

/** People who sign in to the service itself. */
export interface MemberTx {
  /** Until the transaction ends nobody else changes the people of this account. Every change starts here. */
  lockMembers(): Promise<void>;
  /** Without those who were removed, by name. */
  listMembers(): Promise<StoredMember[]>;
  getMember(memberId: string): Promise<StoredMember | null>;
  insertMember(member: StoredMember): Promise<void>;
  updateMember(member: StoredMember): Promise<void>;
  /** There is no update or delete for this record, on purpose. */
  recordMemberChange(change: MemberChange): Promise<void>;
  /** Oldest first. */
  listMemberChanges(): Promise<MemberChange[]>;

  insertSignInCode(code: StoredSignInCode): Promise<void>;
  getSignInCode(codeId: string): Promise<StoredSignInCode | null>;
  /** What the mail server said. It changes nothing else, because the code may have been used in the meantime. */
  recordSignInDelivery(codeId: string, delivery: StoredSignInCode['delivery']): Promise<void>;
  /** Those that were not used or ended, oldest first. */
  listSignInCodes(memberId: string): Promise<StoredSignInCode[]>;
  endSignInCodes(memberId: string, now: string): Promise<number>;

  insertSignIn(signIn: StoredSignIn): Promise<void>;
  getSignIn(signInId: string): Promise<StoredSignIn | null>;
  /** When the device confirmed the person again. */
  confirmSignIn(signInId: string, now: string): Promise<void>;
  touchSignIn(signInId: string, now: string): Promise<void>;
  endSignIn(signInId: string, now: string): Promise<boolean>;
  endSignIns(memberId: string, now: string): Promise<number>;

  insertPasskey(passkey: StoredPasskey): Promise<void>;
  /** The ones that work, of one person or of the whole account. */
  listPasskeys(memberId?: string): Promise<StoredPasskey[]>;
  getPasskey(passkeyId: string): Promise<StoredPasskey | null>;
  removePasskeys(memberId: string, now: string): Promise<number>;
}

/**
 * The only work that happens before an account is known. Keep this list short:
 * every method here is a place where account separation is not automatic.
 */
export interface SystemStore {
  insertAccount(account: StoredAccount): Promise<void>;
  findApiKeyByHash(keyHash: string): Promise<StoredApiKey | null>;
  findOfficeSessionByCode(codeHash: string): Promise<FoundOfficeSession | null>;
  findOfficeSessionByToken(tokenHash: string): Promise<FoundOfficeSession | null>;
  /** The people with this address, at most one for each account. */
  findMembers(email: string): Promise<Whereabouts[]>;
  findSignInCode(codeHash: string): Promise<Whereabouts | null>;
  findSignIn(tokenHash: string): Promise<Whereabouts | null>;
  findPasskey(credentialId: string): Promise<Whereabouts | null>;
  /** Which account a link belongs to. The token must still be checked inside `forAccount`. */
  findAccountForRequest(requestId: string): Promise<string | null>;
  /** `in_progress` requests past their expiry, oldest first. */
  listExpired(now: string, limit: number): Promise<{ accountId: string; requestId: string }[]>;
  /** Requests in which somebody's reminder is due and no reminder waits in the queue yet, oldest first. */
  listRemindersDue(now: string, limit: number): Promise<{ accountId: string; requestId: string }[]>;

  /** Running batches without a job that could go on with them. */
  listRunningBatches(limit: number): Promise<{ accountId: string; batchId: string }[]>;
  listIdleBatches(limit: number): Promise<{ accountId: string; batchId: string }[]>;

  /** Leases due jobs using database time. Expired leases may be reclaimed; only the current claim may record a result. `kinds` limits it to those kinds, so slow webhooks cannot hold up emails. Accounts with the fewest live leases of those kinds come first, then the oldest job, so one busy account cannot hold up the others. */
  claimJobs(limit: number, leaseSeconds: number, kinds?: readonly Job['kind'][]): Promise<ClaimedJob[]>;
  /** Only the unexpired current claim may renew its lease or record its result. */
  extendClaim(jobId: string, attempt: number, leaseSeconds: number): Promise<boolean>;
  completeClaim(jobId: string, attempt: number): Promise<boolean>;
  /** Return an unexpired owned claim immediately; refund only an actual execution try. */
  releaseClaim(jobId: string, attempt: number, countedTry: boolean): Promise<boolean>;
  /** Null delay permanently fails the job and records any finalisation failure in the same transaction. */
  failClaim(jobId: string, attempt: number, error: string, retryDelaySeconds: number | null): Promise<boolean>;
  /** Makes every permanently failed job due again, for an operator who has fixed the cause. Returns how many. */
  retryFailedJobs(): Promise<number>;
  /** Closed accounts that need something: batches and requests to stop, or the erase whose time has come. */
  listClosures(limit: number): Promise<{ accountId: string; erase: boolean }[]>;
  /** One small step of an erase whose time has come. False when there is nothing to do for now. Can be repeated after a crash. */
  eraseStep(accountId: string): Promise<boolean>;
  /** At each start, and again and again while it sends: whether anything goes out. When it does not, as after a restore, every planned erase has to be asked for again. Returns how many there were. */
  beginService(held: boolean): Promise<number>;
  /** Deletes rate-limit windows, office sessions, sign-ins and their codes older than a day and idempotency records older than 30 days. */
  cleanUp(now: string): Promise<void>;

  /** Counts one hit in a fixed window and says whether it is still within the limit. */
  hitRateLimit(key: string, limit: number, windowSeconds: number, now: string): Promise<boolean>;
}

export interface Store {
  forAccount<T>(accountId: string, work: (tx: AccountTx) => Promise<T>): Promise<T>;
  system: SystemStore;
  ping(): Promise<void>;
  close(): Promise<void>;
}

// --- PDF engine --------------------------------------------------------------------

export interface SealSigner {
  signerId: string;
  name: string;
  email: string;
  signedAt: string;
  ip: string | null;
  signature: { method: 'drawn'; imagePng: Uint8Array } | { method: 'typed'; typedName: string };
}

export interface SealInput {
  requestId: string;
  title: string;
  senderName: string;
  /** The account that issued the request, alongside the sender’s stated name. */
  account: {id:string;name:string};
  /** The person who made the sender's confirmation, for the certificate. */
  confirmedBy: string;
  /** The canonical PDF shown to signers. */
  presented: Uint8Array;
  /** Sealing must stop if the presented PDF does not match this hash. */
  presentedSha256: string;
  /** Hash of the uploaded bytes, retained for the certificate. */
  originalSha256: string;
  placement: Placement;
  signers: SealSigner[];
  evidence: EvidenceEvent[];
  /** The sender confirmed it together with other documents. How many is nobody else's business, so it is not in the evidence here. */
  sentTogether?: boolean;
  /** The last signing time. The actual completion time is recorded separately when files finish. */
  allSignedAt: string;
}

export interface SealedFiles {
  sealed: Uint8Array;
  sealedSha256: string;
  certificate: Uint8Array;
  certificateSha256: string;
}

/** What a reader needs to recognise the certificate that the finished PDFs are signed with. */
export type SigningCertificate = NonNullable<EvidenceEvent['signingCertificate']>;

/** A saved PDF with an empty place for its digital signature, from the `<` at `start` up to and with the `>` before `end`. */
export interface PdfWithPlace { bytes: Uint8Array; start: number; end: number }

/** Puts the organisation's digital signature into finished PDFs. There is none unless the operator set a certificate. */
export interface PdfSigner {
  readonly certificate: SigningCertificate;
  /** How many bytes the place in the PDF has to hold. */
  readonly reservedBytes: number;
  state(now: Date): { state: 'valid'; daysLeft: number } | { state: 'too_early' } | { state: 'expired' };
  /** Throws `unavailable` when the certificate has expired or is not valid yet. */
  assertValid(now: Date): void;
  /** Fills the place and checks the result. May wait for an outside signer, so never call it while holding a place in the PDF queue. */
  sign(pdf: PdfWithPlace, signal?: AbortSignal): Promise<Uint8Array>;
}

/** One line of filled-in text. `x` and `y` are where its letters start and stand, from the top-left corner of the page. */
export interface PrintedLine { page: number; x: number; y: number; size: number; text: string }
export interface FilledPdf { pages: PageInfo[]; presented: Uint8Array; presentedSha256: string }

/** A PNG without any transparent part. */
export interface RedrawnLogo { png: Uint8Array; width: number; height: number }

export interface PdfEngine {
  /** Inspect the upload and return a single canonical presented copy and both hashes.
   * Throws `document_unreadable`, `document_encrypted`, `document_already_signed`, `document_active_content`, `document_hidden_content`, `document_incomplete_appearance`, `document_too_large` or `document_too_many_pages` or `document_page_too_large`. */
  inspect(bytes: Uint8Array): Promise<{ sha256: string; pages: PageInfo[]; presented: Uint8Array; presentedSha256: string }>;
  /** Throws `field_out_of_bounds` when a box does not fit its page. */
  assertPlacement(pages: PageInfo[], placement: PlacementInput, signers: readonly {key:string;name:string}[]): void;
  /** Throws `invalid_request` unless `seal` can draw this image and it is not blank. Called before a drawn signature is accepted. */
  assertSignatureImage(png: Uint8Array): Promise<void>;
  /** Reads a PNG picture and makes a new one of it, so that nothing of the file itself is kept. Throws `invalid_request` with the path `logo`. */
  redrawLogo(png: Uint8Array): Promise<RedrawnLogo>;
  /** Throws invalid_request if the typed signature cannot be rendered without code points. */
  assertTypedSignature(name: string, boxes: readonly {width:number;height:number}[]): void;
  /** Exact string printed in a name box, including substitutions for unsupported glyphs. */
  formatName(name: string): string;
  /** Whether the exact name can be printed without character codes. */
  canPrintName(name: string): boolean;
  /** Exact UTC date label printed in a date box. */
  formatDate(instant: string): string;
  /** Throws `invalid_request` with the path `values.<key>` for an unknown key and for a date or amount in a wrong format. */
  assertValueFormats(blanks: readonly Blank[], values: Values): void;
  /** Exact text printed in a blank, including substitutions for unsupported glyphs. */
  formatValue(text: string): string;
  /** Throws `invalid_request` when a box is off its page or too small for any text, or a symbol cannot be printed. */
  assertBlanks(pages: PageInfo[], blanks: readonly Blank[]): void;
  /** Throws `invalid_request` when a box covers words of this presented PDF. Lines of dots and underscores are there to be covered. */
  assertNoWordsCovered(presented: Uint8Array, presentedSha256: string, pages: PageInfo[], blanks: readonly Blank[]): Promise<void>;
  /** Throws `invalid_request` with the path `values.<key>` for what is missing, wrong or too long. The result has the texts without the empty ones. */
  layoutValues(blanks: readonly Blank[], values: Values): { values: Values; lines: PrintedLine[] };
  /**
   * Everything that one signer filled in: the answers with every key, each printed line, and what is wrong, with the paths
   * `answers.<key>` and `initials`. It never throws for what was typed. With `missing`, what is required has to be there.
   */
  layoutAnswers(inputs: readonly Omit<InputFieldInput, 'signer'>[], initialsBoxes: readonly { page: number; x: number; y: number; width: number; height: number }[], given: PreviewAnswersInput, missing: boolean):
    { answers: Record<string, string | boolean>; initials?: string; lines: AnswerLine[]; issues: { path: string; message: string }[] };
  /** Initials from a name, or null when they cannot be printed. */
  proposeInitials(name: string): string | null;
  /** Prints the lines on a presented PDF. The result is a new presented PDF. */
  fill(presented: Uint8Array, presentedSha256: string, lines: PrintedLine[]): Promise<FilledPdf>;
  /** Without `signing`, the same input must give identical bytes. With it, each call gives other bytes, because of the time and
   * the signature. A retry after a crash is safe in both cases: the files are saved together with their hashes or not at all. */
  seal(input: SealInput, signing?: { signer: PdfSigner; signedAt: string; signal?: AbortSignal }): Promise<SealedFiles>;
}

// --- signing lifecycle ----------------------------------------------------------------

export interface FileDownload {
  size: number;
  /** Single-use sequence; the final piece is yielded only after hash verification. */
  pieces: AsyncIterable<Uint8Array>;
}

/** Signs the exact UTF-8 payload bytes with the active Ed25519 key. The proof binds file fingerprints and the completion time recorded by the service to the key holder; it establishes neither transmission nor receipt. */
export interface ProofSigner {
  /** Returns the raw signature as unpadded base64url. */
  sign(payload: Uint8Array): string;
  /** Public key entries only, including retired keys. The HTTP route wraps these in { keys }. */
  keys(): ProofKey[];
}

/** A PDF that was filled in and is not stored yet. */
export interface FilledDocument { document: StoredDocument; bytes: Uint8Array }
/**
 * Work that the PDF queue has to do before a change can be saved. It never runs inside a transaction:
 * plan it in one, run it, and give the result to the call that saves the change. Null when there is none.
 */
export type PdfWork<T> = (() => Promise<T>) | null;

export interface SigningService {
  uploadDocument(caller: Caller, input: { filename: string; bytes: Uint8Array }, answer?: UploadAnswer): Promise<Document>;
  getDocument(caller: Caller, documentId: string): Promise<Document>;

  /** With `tx`, the caller's own transaction is used, so the request and the idempotency record are saved together or not at all. */
  createRequest(caller: Caller, input: CreateSignatureRequestInput, origin: RequestOrigin, tx?: AccountTx): Promise<SignatureRequest>;
  /** Without blanks it uses the template's own PDF, without a copy. With blanks and `tx` it needs the filled-in PDF. The result is an ordinary request. */
  createRequestFromTemplate(caller: Caller, input: CreateRequestFromTemplateInput, origin: RequestOrigin, tx?: AccountTx, filled?: FilledDocument): Promise<SignatureRequest>;
  /** For both ways of using a template. Checks everything that can be checked before the PDF is made. */
  planFilling(caller: Caller, input: Pick<CreateRequestFromTemplateInput, 'template' | 'people' | 'extraPeople' | 'signaturePage' | 'values'>, tx: AccountTx): Promise<PdfWork<FilledDocument>>;
  /** For the correction of a filled-in draft. */
  planCorrection(caller: Caller, input: OfficeDraftInput, tx: AccountTx): Promise<PdfWork<FilledDocument>>;
  /** One row of a confirmed batch, also when its template was put away since. The caller checked that the batch still runs, in this transaction. Gives the id of the request. */
  planBatchRow(caller: Caller, batch: StoredBatch, content: BatchRowContent, tx: AccountTx): Promise<PdfWork<FilledDocument>>;
  sendBatchRow(caller: Caller, batch: StoredBatch, row: number, content: BatchRowContent, origin: RequestOrigin, tx: AccountTx, filled?: FilledDocument): Promise<string>;
  /** New links for those whose invitation was never accepted, and nothing when there is nobody like that any more. */
  resendBatchRow(caller: Caller, requestId: string, origin: RequestOrigin, tx: AccountTx): Promise<void>;
  getRequest(caller: Caller, requestId: string): Promise<SignatureRequest>;
  listRequests(caller: Caller, query: ListRequestsQuery): Promise<Page<SignatureRequest>>;
  replacePlacement(caller: Caller, requestId: string, placement: PlacementInput): Promise<SignatureRequest>;
  sendRequest(caller: Caller, requestId: string, origin: RequestOrigin): Promise<SignatureRequest>;
  /** Replaces the live links, so older ones stop working. */
  resendRequest(caller: Caller, requestId: string, origin: RequestOrigin): Promise<SignatureRequest>;
  /** Null stops them. A change counts from now, and the same value again changes nothing. */
  changeReminders(caller: Caller, requestId: string, everyDays: number | null): Promise<SignatureRequest>;
  /** With `onlyDraft`, a request that was sent is left alone and the call is refused. */
  voidRequest(caller: Caller, requestId: string, reason: string, origin: RequestOrigin, onlyDraft?: boolean): Promise<SignatureRequest>;
  listEvidence(caller: Caller, requestId: string): Promise<EvidenceEvent[]>;
  readFile(caller: Caller, requestId: string, file: RequestFile): Promise<FileDownload>;
  createPlacementSession(caller: Caller, requestId: string): Promise<PlacementSession>;

  /**
   * Checks what the connecting software wants to open the screens with, and pins the version of the template. Throws for
   * mistakes of that software, with paths below `start`. What is missing or wrong in the user's own record is not refused.
   */
  checkStart(caller: Caller, personId: string, start: OfficeStart, tx: AccountTx): Promise<StoredOfficeStart>;
  /** For `createFromStart`. Throws `invalid_request` when the person has to complete something first. */
  planStart(caller: OfficeCaller, tx: AccountTx): Promise<PdfWork<FilledDocument>>;
  /** Makes the draft and erases what the session was opened with. With `first`, the caller keeps the answer under the start key. */
  createFromStart(caller: OfficeCaller, origin: RequestOrigin, tx: AccountTx, filled: FilledDocument | undefined, first: boolean): Promise<{ id: string }>;
  /** The form to complete. Only for the session itself. */
  describeStart(caller: OfficeCaller): Promise<Omit<OfficeStartForm, 'template'> & { template?: TemplateUse }>;
  canStart(caller: OfficeCaller): Promise<boolean>;

  /** Office screens. Each needs `caller.person`, and a sender can only reach their own records. */
  createOfficeDraft(caller: Caller, input: OfficeDraftInput, metadata: Record<string, string>, origin: RequestOrigin, tx?: AccountTx, filled?: FilledDocument): Promise<OfficeRequest>;
  createOfficeDraftFromTemplate(caller: Caller, input: OfficeTemplateDraftInput, metadata: Record<string, string>, origin: RequestOrigin, tx?: AccountTx, filled?: FilledDocument): Promise<OfficeRequest>;
  /** The presented PDF, also when no request uses it. */
  readDocumentFile(caller: Caller, documentId: string): Promise<FileDownload>;
  /** The presented PDF of a document, for a manager who places the boxes of a template. */
  readOfficeDocument(caller: Caller, documentId: string): Promise<FileDownload>;
  getOfficeRequest(caller: Caller, requestId: string): Promise<OfficeRequest>;
  listOfficeRequests(caller: Caller, query: ListRequestsQuery): Promise<Page<OfficeRequest>>;
  changeOfficeReminders(caller: Caller, requestId: string, everyDays: number | null): Promise<OfficeRequest>;
  openOfficePlacement(caller: Caller, requestId: string): Promise<OfficePlacementView>;
  saveOfficePlacement(caller: Caller, requestId: string, input: SavePlacementInput, origin: RequestOrigin): Promise<OfficePlacementView>;
  /** Refused with `placement_changed` unless the document and boxes are still the ones the sender saw. */
  sendOfficeRequest(caller: Caller, requestId: string, input: OfficeSendInput, origin: RequestOrigin): Promise<OfficeRequest>;

  /** Link holders. Every failure to match a link is the same `link_invalid` error. */
  signingOutcome(requestId: string, token: string): Promise<SigningOutcome>;
  /** The account whose logo the page of this link may show, also after the signer has signed. Writes nothing down. */
  accountOfLink(page: 'sign' | 'place' | 'files', requestId: string, token: string): Promise<string>;
  openSigning(requestId: string, token: string, origin: RequestOrigin): Promise<SigningView>;
  /** Hold the last piece while checking the complete document hash. Record release of the complete document for download immediately before yielding that piece, so a fast client can sign after receiving the last byte. This record does not establish receipt or reading. The HTTP caller waits for each write before advancing the iterator and closes it on disconnect. */
  readSigningDocument(requestId: string, token: string, origin: RequestOrigin): Promise<FileDownload>;
  /** Exactly what would be printed for what was typed so far. Saves nothing. */
  chooseLanguage(requestId: string, token: string, input: ChooseLanguageInput): Promise<AgreedView>;
  accountLanguage(caller: Caller): Promise<AccountLanguage>;
  saveAccountLanguage(caller: Caller, input: SaveAccountLanguageInput): Promise<AccountLanguage>;
  previewAnswers(requestId: string, token: string, input: PreviewAnswersInput): Promise<AnswersPreview>;
  submitSignature(requestId: string, token: string, input: SubmitSignatureInput, origin: RequestOrigin): Promise<void>;
  decline(requestId: string, token: string, input: DeclineInput, origin: RequestOrigin): Promise<void>;
  openPlacement(requestId: string, token: string): Promise<PlacementView>;
  readPlacementDocument(requestId: string, token: string): Promise<FileDownload>;
  savePlacement(requestId: string, token: string, input: SavePlacementInput): Promise<PlacementView>;
  keepPlacement(requestId: string, token: string): Promise<PlacementView>;
  openFiles(requestId: string, token: string): Promise<FilesView>;
  readSignedFile(requestId: string, token: string, file: SignedFile): Promise<FileDownload>;

  /** Worker entry points. Each is safe to run again after a crash. From the second of `tries` on, an email goes without the logo. */
  runInviteSigner(job: Extract<Job, { kind: 'invite_signer' }>, signal?: AbortSignal, tries?: number): Promise<void>;
  runRemindSigner(job: Extract<Job, { kind: 'remind_signer' }>, signal?: AbortSignal): Promise<void>;
  runNotifyOutcome(job: Extract<Job, { kind: 'notify_outcome' }>, signal?: AbortSignal, tries?: number): Promise<void>;
  runFinalise(job: FinaliseJob, signal?: AbortSignal): Promise<void>;
  expireDue(limit: number): Promise<number>;
  /** Cancels one request that is out for signing, because its account was closed, if it still is. */
  cancelForClosure(accountId: string, requestId: string): Promise<void>;
  /** Puts due reminders into the queue. Returns how many. */
  remindDue(limit: number): Promise<number>;
}

// --- API keys and webhooks ------------------------------------------------------------

export interface ApiKeyService {
  createAccount(name: string): Promise<StoredAccount>;
  /** `plaintext` is returned once and cannot be read again. */
  createKey(input: {
    accountId: string;
    label: string;
    scopes: ApiScope[];
    expiresAt: string | null;
  }): Promise<{ apiKeyId: string; plaintext: string }>;
  revokeKey(accountId: string, apiKeyId: string): Promise<boolean>;
  /** Null for a key that is malformed, unknown, expired or revoked. */
  authenticate(plaintext: string): Promise<Caller | null>;
  /** Makes the customer's account or renames it. The caller's key must hold `accounts:manage`. */
  saveCustomer(caller: Caller, reference: string, name: string): Promise<CustomerAccount>;
  /** The same key, but acting in a customer's account and nowhere else. Null for a reference this product has not made. */
  actFor(caller: Caller, reference: string): Promise<Caller | null>;
}

/** An office caller and the session they are using. */
export interface OfficeCaller extends Caller {
  person: OfficePerson & { role: OfficeRole };
  sessionId: string;
  /** When the session ends at the latest. */
  expiresAt: string;
  metadata: Record<string, string>;
  /** Only when the session was opened with a `start`. */
  startKey?: string;
}

/** Opens the office screens for people the connecting software has already signed in. */
export type StoredLook = AccountLook;
/** The logo and the colour of an account. */
export interface LookService {
  get(caller: Caller): Promise<AccountLook>;
  setColour(caller: Caller, input: SaveLookInput): Promise<AccountLook>;
  /** `stillAllowed` runs when the picture was read, just before it is saved. */
  setLogo(caller: Caller, png: Uint8Array, stillAllowed: () => Promise<void>): Promise<AccountLook>;
  removeLogo(caller: Caller): Promise<void>;
  /** Throws `not_found` when the account has none. */
  readLogo(accountId: string): Promise<Uint8Array>;
  /** Adds `look` to what a page gets, and leaves the view as it is when nothing was set or it cannot be read. */
  dress<T extends object>(account: string | (() => Promise<string | null>), view: T): Promise<T & { look?: Look }>;
}

/** Who changes people. `memberId` is null for a command on the server. */
/** A command on the server has no `memberId`. A person names their sign-in, which has to be confirmed by a device lately. */
export interface MemberActor extends RequestOrigin { memberId: string | null; signInId?: string }
/** The people who can sign in to the service itself. A setup code is returned once and cannot be read again. */
export interface MemberService {
  list(accountId: string): Promise<(Pick<StoredMember, 'id' | 'name' | 'email' | 'role' | 'addedAt'> & { devices: number })[]>;
  /** Throws `member_exists` or `member_limit`. Only a manager gets a setup code. */
  add(accountId: string, input: MemberInput, by: MemberActor): Promise<{ memberId: string; setupCode: string | null }>;
  /** Ends everything that is open. Throws `last_manager`. */
  remove(accountId: string, memberId: string, by: MemberActor): Promise<void>;
  changeRole(accountId: string, memberId: string, role: OfficeRole, by: MemberActor): Promise<{ setupCode: string | null }>;
  /** Takes the devices of a manager away and gives a new setup code. */
  newDevice(accountId: string, memberId: string, by: MemberActor): Promise<{ setupCode: string }>;
}

/** All texts in base64url, as browsers need them. */
export interface DeviceOptions { challenge: string; rp: { id: string; name: string }; user: { id: string; name: string; displayName: string }; existing: string[] }

export interface SignInService {
  /** Sends a code to everybody with this address, or nothing. The result is the end of that work and not for the person who asks: the answer never depends on it. */
  ask(email: string): Promise<void>;
  /**
   * Uses up a code. `before` is the token that this browser had until now: one browser has one sign-in, so that one ends.
   * Throws `sign_in_refused`, the one answer for everything that does not fit. `set_up` is a manager who has to set up a device first.
   */
  enter(email: string, code: string, before?: string): Promise<Whereabouts & { token: string; stage: StoredSignIn['stage'] }>;
  /** The sign-in that this cookie belongs to. Whether it still works is checked where it is used. */
  find(token: string): Promise<Whereabouts | null>;
  /** Whether it is a manager who still has to set up the first device, and has time for it. */
  needsDevice(signIn: Whereabouts): Promise<boolean>;
  /** What the browser needs to make a key. With a setup code for the first device, without one for a further one. */
  startDevice(signIn: Whereabouts, setupCode?: string): Promise<DeviceOptions>;
  /** Saves the device. The first one signs in with it and gives a new token, and its setup code is used up. A further one leaves the sign-in as it is. `told` ends when the managers have their email. */
  saveDevice(signIn: Whereabouts, credential: MadeCredential, setupCode: string | undefined, origin: RequestOrigin): Promise<{ token: string | null; told: Promise<void> }>;
  /** `browser` is a secret of this browser. The answer is taken from no other one. */
  startWithDevice(browser: string): { challenge: string; rpId: string };
  enterWithDevice(browser: string, credential: UsedCredential, before?: string): Promise<{ token: string }>;
  startConfirmation(signIn: Whereabouts): Promise<{ challenge: string; rpId: string; credentials: string[] }>;
  confirm(signIn: Whereabouts, credential: UsedCredential): Promise<void>;
  /** An email to every manager, because this is how somebody would stay in an account for good. Ends when it is done and never fails. */
  tellManagers(accountId: string, about: 'manager_added' | 'new_device', memberId: string, by: string): Promise<void>;
  /** Ends it, with every page that was opened from it. */
  leave(token: string): Promise<void>;
}

export interface OfficeSessionService {
  /** A manager needs a key that also holds `sessions:create_manager`. */
  create(caller: Caller, input: CreateOfficeSessionInput): Promise<OfficeSessionLink>;
  endForPerson(caller: Caller, personId: string): Promise<number>;
  /** The connecting software says that the person may go on. It never brings back a session that ended or ran out. */
  confirmForPerson(caller: Caller, input: ConfirmOfficeSessionsInput): Promise<number>;
  /** Opens the screens for somebody who signed in here. Throws `office_session_ended` when that sign-in cannot be used. */
  openFor(signIn: Whereabouts): Promise<{ token: string; view: OfficeView }>;
  /** Swaps the code from the link for a token. Throws `office_session_ended` for a code that is wrong, used or too old. */
  start(code: string): Promise<{ token: string; view: OfficeView }>;
  /** Null for a token that is wrong, idle for too long or ended, or whose key no longer works. */
  authenticate(token: string): Promise<OfficeCaller | null>;
  view(caller: OfficeCaller): Promise<OfficeView>;
  end(caller: OfficeCaller): Promise<void>;
}

/** In the office screens only a manager can make, change or put away a template. Everybody can read them. */
export type TemplateInput = CreateTemplateInput | SaveTemplateInput;
export interface TemplateService {
  /** A sender does not see what was put away. */
  list(caller: Caller): Promise<TemplateSummary[]>;
  get(caller: Caller, templateId: string, version?: number): Promise<Template>;
  getForOffice(caller: Caller, templateId: string, version?: number): Promise<OfficeTemplate>;
  /** With blanks and `tx`, needs the answer of `planCheck` for the same input. */
  create(caller: Caller, input: CreateTemplateInput, tx?: AccountTx, checked?: TemplateInput): Promise<Template>;
  save(caller: Caller, templateId: string, input: SaveTemplateInput, tx?: AccountTx, checked?: TemplateInput): Promise<Template>;
  /** Looks whether the blanks cover words of the PDF. */
  planCheck(caller: Caller, input: TemplateInput, tx: AccountTx): Promise<PdfWork<TemplateInput>>;
  setArchived(caller: Caller, templateId: string, archived: boolean): Promise<TemplateSummary>;
}

export interface WebhookService {
  /** `secret` is returned once, on creation and on rotation. */
  createEndpoint(caller: Caller, input: CreateWebhookEndpointInput): Promise<WebhookEndpoint & { secret: string }>;
  listEndpoints(caller: Caller): Promise<WebhookEndpoint[]>;
  deleteEndpoint(caller: Caller, endpointId: string): Promise<void>;
  rotateSecret(caller: Caller, endpointId: string, input: RotateWebhookSecretInput): Promise<{ secret: string }>;

  runFanOut(job: Extract<Job, { kind: 'fan_out_event' }>): Promise<void>;
  /** Rejects when the delivery should be retried. */
  runDelivery(job: Extract<Job, { kind: 'deliver_event' }>): Promise<void>;
}
