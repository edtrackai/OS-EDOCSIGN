/** The types of osedocsign.mjs. Copy both files. The whole API is described at /openapi.json of your signing service. */

/** The company that the person works in: your own permanent id for it, and its name. */
export interface Customer { id: string | number; name: string }
/** Your own permanent id for the person who uses your software. */
export interface Person { id: string; name: string; email?: string | null }
/** `key` is your own word for the person. Lower `order` signs first. */
export interface Signer { key: string; name: string; email: string; order?: number }
/** Somebody for a role of a template. */
export interface TemplatePerson { role: string; name: string; email: string }
/** A box on a page, in points from the top left corner. `signer` is the key of its person. */
export interface Box { signer: string; type: string; page: number; x: number; y: number; width: number; height: number }
/** Something that a person fills in while signing, for example a `text` or a `checkbox`. */
export interface Input { signer: string; key: string; label: string; kind: string; required?: boolean; size?: number; symbol?: string; maxLength?: number; boxes: Omit<Box, 'signer' | 'type'>[] }
export type Placement = { mode: 'signature_page' } | { mode: 'fields'; fields: Box[]; inputs?: Input[] };
/** By the id, or by your own name for it. Without `version`, the newest one. */
export type TemplateChoice = ({ id: string } | { reference: string }) & { version?: number };

/** `remindEveryDays`: 1 to 30, or null for no reminders. */
interface StartWords { title?: string; message?: string; expiresInDays?: number; remindEveryDays?: number | null; senderName?: string }
export type Start =
  | StartWords & { template: TemplateChoice; people?: { role: string; name?: string; email?: string }[]; values?: Record<string, string> }
  | StartWords & { documentId: string; title: string; signers?: Signer[]; placement?: Placement };

/** Somebody on your side has read the statement in the API description, and says so for this document. */
export interface SenderConfirmation { version: string; accepted: true; confirmedBy: string }
interface Sending { senderName: string; senderConfirmation: SenderConfirmation; message?: string; expiresInDays?: number; remindEveryDays?: number | null; metadata?: Record<string, string> }
export interface DocumentToSend extends Sending { documentId: string; title: string; placement?: Placement }
export interface TemplateToSend extends Sending { template: TemplateChoice; title?: string; values?: Record<string, string> }

export interface StoredDocument { id: string; filename: string; sha256: string; byteSize: number }
export type Status = 'draft' | 'in_progress' | 'completing' | 'completed' | 'declined' | 'voided' | 'expired';
export interface SignatureRequest {
  id: string; documentId: string; title: string; status: Status; metadata: Record<string, string>;
  signers: { id: string; key: string; name: string; email: string; order: number; status: string }[];
  expiresAt: string | null; createdAt: string; sentAt: string | null; completedAt: string | null;
  hashes: Record<'original' | 'presented', string> & Record<'sealed' | 'certificate' | 'proof', string | null>;
}
export interface WebhookEvent {
  id: string; occurredAt: string;
  type: 'request.sent' | 'request.viewed' | 'request.signer_signed' | 'request.completed' | 'request.completion_failed' | 'request.declined' | 'request.voided' | 'request.expired';
  data: { requestId: string; status: Status; signerId: string | null; metadata: Record<string, string> };
}

/** Where your software keeps the secrets of the webhooks, one list for each customer. */
export interface Webhook {
  /** For example `https://app.example.com/signing-webhook/{customer}`. Without `{customer}` when your key belongs to one single account. */
  url: string;
  /** All secrets that you saved for this customer, or an empty list. The id is always text, and empty for a single account. */
  secrets(customerId: string): string[] | Promise<string[]>;
  /** Adds one to that list, and keeps the earlier ones. */
  save(customerId: string, secret: string): void | Promise<void>;
}
/** What was wrong: `path` is the field, for example `signers.0.email`. */
export interface Issue { path: string; message: string }

export class SigningError extends Error {
  /** The code of the service, for example `not_found`, or one of this file: `no_answer`, `redirect_refused`, `unexpected_answer`,
   * `file_damaged`, `wrong_input`, `webhook_unsigned`, `webhook_old`, `webhook_signature`. */
  code: string;
  /** 0 when no usable answer came. */
  status: number;
  /** The texts can hold names of people, so think before you write them into a log. */
  issues: Issue[];
  /** Look for this in the log of the signing service. */
  requestId: string | null;
  /** Seconds. */
  retryAfter: number | null;
}

export class Signing {
  /** `timeout` is in seconds, for each call. Normally 10, and 60 for an upload and for each finished file. */
  constructor(settings: { url: string; key: string | undefined; webhook?: Webhook; timeout?: number });
  link(person: Person, customer?: Customer, more?: { role?: 'sender' | 'manager'; metadata?: Record<string, string>; start?: Start; confirmEveryMinutes?: number }): Promise<{ url: string; expiresAt: string }>;
  uploadDocument(pdf: Uint8Array, customer?: Customer, filename?: string): Promise<StoredDocument>;
  createAndSend(document: DocumentToSend, signers: Signer[], customer: Customer | undefined, idempotencyKey: string): Promise<SignatureRequest>;
  createAndSend(document: TemplateToSend, people: TemplatePerson[], customer: Customer | undefined, idempotencyKey: string): Promise<SignatureRequest>;
  request(id: string, customer?: Pick<Customer, 'id'>): Promise<SignatureRequest>;
  files(id: string, customer?: Pick<Customer, 'id'>): Promise<{ sealed: Uint8Array; certificate: Uint8Array; proof: Uint8Array }>;
  void(id: string, reason: string, customer?: Pick<Customer, 'id'>): Promise<SignatureRequest>;
  addCustomer(customer: Customer): Promise<void>;
  call(method: string, path: string, options?: { customer?: Pick<Customer, 'id'>; body?: object | Uint8Array; idempotencyKey?: string }): Promise<any>;
}

/** `rawBody` is the body as it arrived. An object that was already read from JSON does not fit here, because its signature cannot be checked. */
export function readWebhook(headers: Headers | Record<string, string | string[] | undefined>, rawBody: string | Uint8Array, secrets: string[], now?: number): WebhookEvent;
