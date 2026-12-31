/**
 * The seams between the parts of the service. Each part is built against these
 * interfaces only, so parts can be written, tested and replaced on their own.
 */
import type {
  ApiScope,
  CreateSignatureRequestInput,
  CreateWebhookEndpointInput,
  DeclineInput,
  Document,
  EvidenceEvent,
  IdKind,
  ListRequestsQuery,
  Page,
  PageInfo,
  Placement,
  PlacementInput,
  PlacementSession,
  RequestFile,
  SignatureMethod,
  SignatureRequest,
  SigningView,
  SubmitSignatureInput,
  WebhookEndpoint,
  WebhookEvent,
} from './model.js';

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

/**
 * File bytes, kept apart per account. `put` is create-only: storing different bytes
 * under a used key must throw, and storing the same bytes again must succeed.
 */
export interface BlobStore {
  put(accountId: string, key: string, bytes: Uint8Array): Promise<void>;
  /** Null when this account has nothing under the key. */
  get(accountId: string, key: string): Promise<Uint8Array | null>;
}

export interface EmailMessage {
  /** Stable across retries, so a mail provider can drop duplicates. For an invitation it includes the link generation. */
  messageId: string;
  to: { name: string; email: string };
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  /** Resolves when the message is accepted. Rejects when it should be retried. */
  send(message: EmailMessage): Promise<void>;
}

// --- who is calling ----------------------------------------------------------

/** Built only by the API-key check. Every account-owned read or write takes `accountId` from here. */
export interface Caller {
  accountId: string;
  apiKeyId: string;
  scopes: readonly ApiScope[];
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
  blobKey: string;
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
  signature: StoredSignature | null;
}

export interface StoredRequest {
  accountId: string;
  request: SignatureRequest;
  signerSecrets: StoredSignerSecret[];
  placementTokenHash: string | null;
  placementTokenExpiresAt: string | null;
  sealedBlobKey: string | null;
  certificateBlobKey: string | null;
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
  | { kind: 'notify_outcome'; accountId: string; requestId: string }
  | { kind: 'finalise_request'; accountId: string; requestId: string }
  | { kind: 'fan_out_event'; accountId: string; event: WebhookEvent }
  | { kind: 'deliver_event'; accountId: string; deliveryId: string; endpointId: string; event: WebhookEvent };

export interface ClaimedJob {
  id: string;
  job: Job;
  /** 1 on the first try. */
  attempt: number;
}

export interface IdempotencyRecord {
  /** SHA-256 of the method, path and body, to catch a key reused for something else. */
  fingerprint: string;
  /** Null while the first request is still running. */
  response: { status: number; body: unknown } | null;
}

// --- storage ---------------------------------------------------------------------

/**
 * One account's data. Everything inside one `forAccount` call commits together or
 * not at all.
 *
 * No method takes an account id, so no caller can ask for somebody else's record:
 * it looks the same as one that does not exist. Writing a record whose `accountId`
 * is different must throw. The database enforces the same rule itself, so a wrong
 * query still cannot cross accounts.
 */
export interface AccountTx {
  insertApiKey(key: StoredApiKey): Promise<void>;
  revokeApiKey(apiKeyId: string, revokedAt: string): Promise<boolean>;

  insertDocument(document: StoredDocument): Promise<void>;
  getDocument(documentId: string): Promise<StoredDocument | null>;

  insertRequest(record: StoredRequest): Promise<void>;
  getRequest(requestId: string): Promise<StoredRequest | null>;
  /** Locks the row until the transaction ends. Every state change starts here. */
  lockRequest(requestId: string): Promise<StoredRequest | null>;
  updateRequest(record: StoredRequest): Promise<void>;
  /** Newest first. */
  listRequests(query: ListRequestsQuery): Promise<Page<SignatureRequest>>;

  /** There is no update or delete for evidence, on purpose. */
  appendEvidence(requestId: string, event: EvidenceEvent): Promise<void>;
  /** Oldest first. */
  listEvidence(requestId: string): Promise<EvidenceEvent[]>;

  insertWebhookEndpoint(endpoint: StoredWebhookEndpoint): Promise<void>;
  getWebhookEndpoint(endpointId: string): Promise<StoredWebhookEndpoint | null>;
  listWebhookEndpoints(): Promise<StoredWebhookEndpoint[]>;
  updateWebhookEndpoint(endpoint: StoredWebhookEndpoint): Promise<void>;
  deleteWebhookEndpoint(endpointId: string): Promise<boolean>;

  enqueue(job: Job, runAt?: string): Promise<void>;

  /** Records the key if it is new and returns null. Otherwise returns what is stored. */
  beginIdempotent(key: string, fingerprint: string, now: string): Promise<IdempotencyRecord | null>;
  finishIdempotent(key: string, response: { status: number; body: unknown }): Promise<void>;
  /** Frees the key after a failure, so the caller can try again. */
  abandonIdempotent(key: string): Promise<void>;
}

/**
 * The only work that happens before an account is known. Keep this list short:
 * every method here is a place where account separation is not automatic.
 */
export interface SystemStore {
  insertAccount(account: StoredAccount): Promise<void>;
  findApiKeyByHash(keyHash: string): Promise<StoredApiKey | null>;
  /** Which account a link belongs to. The token must still be checked inside `forAccount`. */
  findAccountForRequest(requestId: string): Promise<string | null>;
  /** `in_progress` requests past their expiry, oldest first. */
  listExpired(now: string, limit: number): Promise<{ accountId: string; requestId: string }[]>;

  /** Leases due jobs so two workers never run the same one. An expired lease is due again. */
  claimJobs(now: string, limit: number, leaseSeconds: number): Promise<ClaimedJob[]>;
  completeJob(jobId: string): Promise<void>;
  /** `retryAt` null marks the job as permanently failed and keeps it for inspection. */
  failJob(jobId: string, error: string, retryAt: string | null): Promise<void>;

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
  /** The person who made the sender's confirmation, for the certificate. */
  confirmedBy: string;
  original: Uint8Array;
  /** Sealing must stop if `original` does not match this. */
  originalSha256: string;
  placement: Placement;
  signers: SealSigner[];
  evidence: EvidenceEvent[];
  completedAt: string;
}

export interface SealedFiles {
  sealed: Uint8Array;
  sealedSha256: string;
  certificate: Uint8Array;
  certificateSha256: string;
}

export interface PdfEngine {
  /** Throws `document_unreadable`, `document_encrypted`, `document_already_signed` or `document_too_many_pages`. */
  inspect(bytes: Uint8Array): Promise<{ sha256: string; pages: PageInfo[] }>;
  /** Throws `field_out_of_bounds` when a box does not fit its page. */
  assertPlacement(pages: PageInfo[], placement: PlacementInput): void;
  /** The same input must give identical bytes, so a retry after a crash is safe. */
  seal(input: SealInput): Promise<SealedFiles>;
}

// --- signing lifecycle ----------------------------------------------------------------

export interface SigningService {
  uploadDocument(caller: Caller, input: { filename: string; bytes: Uint8Array }): Promise<Document>;
  getDocument(caller: Caller, documentId: string): Promise<Document>;

  createRequest(caller: Caller, input: CreateSignatureRequestInput, origin: RequestOrigin): Promise<SignatureRequest>;
  getRequest(caller: Caller, requestId: string): Promise<SignatureRequest>;
  listRequests(caller: Caller, query: ListRequestsQuery): Promise<Page<SignatureRequest>>;
  replacePlacement(caller: Caller, requestId: string, placement: PlacementInput): Promise<SignatureRequest>;
  sendRequest(caller: Caller, requestId: string, origin: RequestOrigin): Promise<SignatureRequest>;
  /** Replaces the live links, so older ones stop working. */
  resendRequest(caller: Caller, requestId: string, origin: RequestOrigin): Promise<SignatureRequest>;
  voidRequest(caller: Caller, requestId: string, reason: string, origin: RequestOrigin): Promise<SignatureRequest>;
  listEvidence(caller: Caller, requestId: string): Promise<EvidenceEvent[]>;
  readFile(caller: Caller, requestId: string, file: RequestFile): Promise<Uint8Array>;
  createPlacementSession(caller: Caller, requestId: string): Promise<PlacementSession>;

  /** Link holders. Every failure to match a link is the same `link_invalid` error. */
  openSigning(requestId: string, token: string, origin: RequestOrigin): Promise<SigningView>;
  readSigningDocument(requestId: string, token: string): Promise<Uint8Array>;
  submitSignature(requestId: string, token: string, input: SubmitSignatureInput, origin: RequestOrigin): Promise<void>;
  decline(requestId: string, token: string, input: DeclineInput, origin: RequestOrigin): Promise<void>;
  openPlacement(requestId: string, token: string): Promise<{ request: SignatureRequest; pages: PageInfo[] }>;
  readPlacementDocument(requestId: string, token: string): Promise<Uint8Array>;
  savePlacement(requestId: string, token: string, placement: PlacementInput): Promise<SignatureRequest>;

  /** Worker entry points. Each is safe to run again after a crash. */
  runInviteSigner(job: Extract<Job, { kind: 'invite_signer' }>): Promise<void>;
  runNotifyOutcome(job: Extract<Job, { kind: 'notify_outcome' }>): Promise<void>;
  runFinalise(job: Extract<Job, { kind: 'finalise_request' }>): Promise<void>;
  expireDue(limit: number): Promise<number>;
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
}

export interface WebhookService {
  /** `secret` is returned once, on creation and on rotation. */
  createEndpoint(caller: Caller, input: CreateWebhookEndpointInput): Promise<WebhookEndpoint & { secret: string }>;
  listEndpoints(caller: Caller): Promise<WebhookEndpoint[]>;
  deleteEndpoint(caller: Caller, endpointId: string): Promise<void>;
  rotateSecret(caller: Caller, endpointId: string): Promise<{ secret: string }>;

  runFanOut(job: Extract<Job, { kind: 'fan_out_event' }>): Promise<void>;
  /** Rejects when the delivery should be retried. */
  runDelivery(job: Extract<Job, { kind: 'deliver_event' }>): Promise<void>;
}
