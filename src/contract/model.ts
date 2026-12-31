/**
 * The public vocabulary and wire formats of the e-signature service.
 *
 * Nothing here knows what business the caller is in. A caller's own references
 * travel in `metadata` and come back unchanged.
 */
import { z } from 'zod';

export const LIMITS = {
  documentBytes: 20 * 1024 * 1024,
  documentPages: 200,
  signers: 20,
  fields: 200,
  /** Base64 length of a drawn signature PNG data URL. */
  signatureImageChars: 1_000_000,
  metadataKeys: 20,
  expiryDaysDefault: 14,
  expiryDaysMax: 90,
  placementSessionMinutes: 60,
} as const;

// --- ids -------------------------------------------------------------------

export const ID_PREFIX = {
  account: 'acc',
  apiKey: 'key',
  document: 'doc',
  request: 'req',
  signer: 'sgn',
  field: 'fld',
  evidence: 'evd',
  webhookEndpoint: 'whe',
  event: 'evt',
  delivery: 'dlv',
} as const;
export type IdKind = keyof typeof ID_PREFIX;

export function idSchema(kind: IdKind) {
  return z.string().regex(new RegExp(`^${ID_PREFIX[kind]}_[0-9a-z]{26}$`), `Not a valid ${kind} id`);
}

const IsoInstantSchema = z.iso.datetime();
const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

// --- API keys --------------------------------------------------------------

export const ApiScopeSchema = z.enum([
  'documents:write',
  'documents:read',
  'requests:write',
  'requests:read',
  'webhooks:manage',
]);
export type ApiScope = z.infer<typeof ApiScopeSchema>;

// --- documents -------------------------------------------------------------

/** Page size as a reader sees it: after the crop box and page rotation are applied. */
export const PageInfoSchema = z.object({
  widthPt: z.number().positive(),
  heightPt: z.number().positive(),
});
export type PageInfo = z.infer<typeof PageInfoSchema>;

export const DocumentSchema = z.object({
  id: idSchema('document'),
  filename: z.string(),
  sha256: Sha256Schema,
  byteSize: z.number().int().positive(),
  pages: z.array(PageInfoSchema).min(1),
  createdAt: IsoInstantSchema,
});
export type Document = z.infer<typeof DocumentSchema>;

// --- fields ----------------------------------------------------------------

/**
 * `signature` is the signer's mark. `name` and `date` are filled in by the
 * service from the signer's name and the moment they signed.
 */
export const FieldTypeSchema = z.enum(['signature', 'name', 'date']);
export type FieldType = z.infer<typeof FieldTypeSchema>;

/**
 * Position in PDF points (72 per inch) from the TOP-LEFT corner of the page as a
 * reader sees it. Page numbers start at 1. The PDF engine alone converts this to
 * the file's internal coordinates.
 */
const FieldBoxShape = {
  type: FieldTypeSchema,
  page: z.number().int().min(1),
  x: z.number().min(0),
  y: z.number().min(0),
  width: z.number().min(8).max(2000),
  height: z.number().min(8).max(2000),
};

/** `signer` is the caller's own `key` for a signer in the same request. */
export const FieldInputSchema = z.object({ signer: z.string().min(1).max(64), ...FieldBoxShape }).strict();
export type FieldInput = z.infer<typeof FieldInputSchema>;

export const FieldSchema = z.object({
  id: idSchema('field'),
  signerId: idSchema('signer'),
  ...FieldBoxShape,
});
export type Field = z.infer<typeof FieldSchema>;

/**
 * Where people sign.
 * - `signature_page`: the service adds a page at the end with one block per signer. Works with any PDF.
 * - `fields`: exact boxes, sent by the caller or saved from the hosted placement page.
 */
export const PlacementInputSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('signature_page') }).strict(),
  z.object({ mode: z.literal('fields'), fields: z.array(FieldInputSchema).max(LIMITS.fields) }).strict(),
]);
export type PlacementInput = z.infer<typeof PlacementInputSchema>;

export const PlacementSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('signature_page') }),
  z.object({ mode: z.literal('fields'), fields: z.array(FieldSchema) }),
]);
export type Placement = z.infer<typeof PlacementSchema>;

// --- statements people agree to ---------------------------------------------

/**
 * The service cannot tell whether an uploaded PDF must be a deed or be witnessed,
 * so a named person on the sender's side has to confirm it needs neither, for every
 * document. The exact wording, its version and that name are stored in the evidence
 * trail. The certificate shows it as the sender's statement, never as something the
 * service checked. Changing the words means adding a new version.
 */
export const SENDER_CONFIRMATION = {
  version: '2026-12-31.v1',
  statement:
    'I confirm that this document is not a deed, does not need a witness, and does not have to be signed in any other special way by law (as a will does, for example). I understand that this service does not check this, and that I am responsible for it.',
} as const;

export const SIGNER_CONSENT_VERSION = '2026-12-31.v1';
export function signerConsentStatement(signerName: string): string {
  return `I confirm that I am ${signerName.trim()}, that I have read and agree to this document, and that I intend my electronic signature to be my legal signature, in the same way as signing on paper.`;
}

// --- signature requests -----------------------------------------------------

/**
 * draft -> in_progress -> completing -> completed
 * in_progress -> declined | voided | expired. A draft can also be voided.
 * `completing` means everyone has signed and the final files are being produced.
 */
export const RequestStatusSchema = z.enum([
  'draft',
  'in_progress',
  'completing',
  'completed',
  'declined',
  'voided',
  'expired',
]);
export type RequestStatus = z.infer<typeof RequestStatusSchema>;

/** `waiting`: not their turn yet. `invited`: their link is live. */
export const SignerStatusSchema = z.enum(['waiting', 'invited', 'viewed', 'signed', 'declined']);
export type SignerStatus = z.infer<typeof SignerStatusSchema>;

export const SignatureMethodSchema = z.enum(['drawn', 'typed']);
export type SignatureMethod = z.infer<typeof SignatureMethodSchema>;

export const SignerInputSchema = z
  .object({
    /** The caller's own label, unique in the request, for example `buyer`. */
    key: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    name: z.string().trim().min(1).max(200),
    email: z.email().max(254),
    /** Lower signs first. Signers with the same number can sign at the same time. */
    order: z.number().int().min(1).max(LIMITS.signers).default(1),
  })
  .strict();
export type SignerInput = z.infer<typeof SignerInputSchema>;

export const SignerSchema = z.object({
  id: idSchema('signer'),
  key: z.string(),
  name: z.string(),
  email: z.string(),
  order: z.number().int(),
  status: SignerStatusSchema,
  viewedAt: IsoInstantSchema.nullable(),
  signedAt: IsoInstantSchema.nullable(),
  declinedAt: IsoInstantSchema.nullable(),
});
export type Signer = z.infer<typeof SignerSchema>;

export const MetadataSchema = z
  .record(z.string().min(1).max(64), z.string().max(500))
  .refine((value) => Object.keys(value).length <= LIMITS.metadataKeys, {
    message: `At most ${LIMITS.metadataKeys} metadata entries are allowed`,
  });

function duplicateIndexes(values: string[]): number[] {
  const seen = new Set<string>();
  return values.flatMap((value, index) => {
    if (seen.has(value)) return [index];
    seen.add(value);
    return [];
  });
}

export const CreateSignatureRequestSchema = z
  .object({
    documentId: idSchema('document'),
    title: z.string().trim().min(1).max(200),
    /** Shown to signers in the invitation email, as plain text. */
    message: z.string().trim().max(2000).optional(),
    /** Who the signers see as the sender. */
    senderName: z.string().trim().min(1).max(200),
    signers: z.array(SignerInputSchema).min(1).max(LIMITS.signers),
    placement: PlacementInputSchema.default({ mode: 'signature_page' }),
    expiresInDays: z.number().int().min(1).max(LIMITS.expiryDaysMax).default(LIMITS.expiryDaysDefault),
    metadata: MetadataSchema.default({}),
    /** False keeps the request as a draft, so signing spots can be chosen first. */
    send: z.boolean().default(true),
    /** Show the sender the current wording first. `confirmedBy` is the person who agreed to it. */
    senderConfirmation: z
      .object({
        version: z.literal(SENDER_CONFIRMATION.version),
        accepted: z.literal(true),
        confirmedBy: z.string().trim().min(1).max(200),
      })
      .strict(),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const index of duplicateIndexes(value.signers.map((signer) => signer.key))) {
      ctx.addIssue({ code: 'custom', path: ['signers', index, 'key'], message: 'Each signer needs a different key' });
    }
    if (value.placement.mode !== 'fields') return;
    const keys = new Set(value.signers.map((signer) => signer.key));
    value.placement.fields.forEach((field, index) => {
      if (!keys.has(field.signer)) {
        ctx.addIssue({
          code: 'custom',
          path: ['placement', 'fields', index, 'signer'],
          message: 'No signer has this key',
        });
      }
    });
    if (!value.send) return;
    for (const [index, signer] of value.signers.entries()) {
      const hasSignature = value.placement.fields.some(
        (field) => field.signer === signer.key && field.type === 'signature',
      );
      if (!hasSignature) {
        ctx.addIssue({
          code: 'custom',
          path: ['signers', index],
          message: 'Each signer needs at least one signature field before sending',
        });
      }
    }
  });
export type CreateSignatureRequestInput = z.infer<typeof CreateSignatureRequestSchema>;

export const ReplacePlacementSchema = z.object({ placement: PlacementInputSchema }).strict();
export const VoidRequestSchema = z.object({ reason: z.string().trim().min(1).max(500) }).strict();

export const SignatureRequestSchema = z.object({
  id: idSchema('request'),
  documentId: idSchema('document'),
  title: z.string(),
  message: z.string().nullable(),
  senderName: z.string(),
  status: RequestStatusSchema,
  signers: z.array(SignerSchema),
  placement: PlacementSchema,
  metadata: MetadataSchema,
  expiresAt: IsoInstantSchema.nullable(),
  createdAt: IsoInstantSchema,
  sentAt: IsoInstantSchema.nullable(),
  completedAt: IsoInstantSchema.nullable(),
  /** SHA-256 of each file, so a caller can check what it downloads. */
  hashes: z.object({
    original: Sha256Schema,
    sealed: Sha256Schema.nullable(),
    certificate: Sha256Schema.nullable(),
  }),
});
export type SignatureRequest = z.infer<typeof SignatureRequestSchema>;

export const ListRequestsQuerySchema = z
  .object({
    status: RequestStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(200).optional(),
  })
  .strict();
export type ListRequestsQuery = z.infer<typeof ListRequestsQuerySchema>;

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

export const RequestFileSchema = z.enum(['original', 'sealed', 'certificate']);
export type RequestFile = z.infer<typeof RequestFileSchema>;

export const PlacementSessionSchema = z.object({ url: z.url(), expiresAt: IsoInstantSchema });
export type PlacementSession = z.infer<typeof PlacementSessionSchema>;

// --- evidence ----------------------------------------------------------------

export const EvidenceTypeSchema = z.enum([
  'created',
  'sent',
  'invited',
  'invite_failed',
  'viewed',
  'signed',
  'declined',
  'resent',
  'voided',
  'expired',
  'completed',
]);
export type EvidenceType = z.infer<typeof EvidenceTypeSchema>;

/** Append-only. `documentSha256` is the original document's hash at that moment. */
export const EvidenceEventSchema = z.object({
  id: idSchema('evidence'),
  type: EvidenceTypeSchema,
  occurredAt: IsoInstantSchema,
  documentSha256: Sha256Schema,
  signerId: idSchema('signer').nullable(),
  /** The API key that acted, when a caller did it. */
  apiKeyId: idSchema('apiKey').nullable(),
  ip: z.string().max(64).nullable(),
  userAgent: z.string().max(1024).nullable(),
  /** The exact words agreed to, for `created` (sender) and `signed` (signer). */
  statement: z.object({ version: z.string(), text: z.string(), agreedBy: z.string() }).nullable(),
  method: SignatureMethodSchema.nullable(),
  reason: z.string().nullable(),
});
export type EvidenceEvent = z.infer<typeof EvidenceEventSchema>;

// --- what a signer sees and sends --------------------------------------------

export const SigningViewSchema = z.object({
  title: z.string(),
  senderName: z.string(),
  message: z.string().nullable(),
  signerName: z.string(),
  documentSha256: Sha256Schema,
  pages: z.array(PageInfoSchema),
  /** This signer's own boxes only. Empty when a signature page is used. */
  fields: z.array(FieldSchema),
  consent: z.object({ version: z.string(), text: z.string() }),
  expiresAt: IsoInstantSchema,
});
export type SigningView = z.infer<typeof SigningViewSchema>;

const PngDataUrlSchema = z
  .string()
  .max(LIMITS.signatureImageChars)
  .regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/, 'The signature must be a PNG data URL');

export const SubmitSignatureSchema = z
  .object({
    signature: z.discriminatedUnion('method', [
      z.object({ method: z.literal('drawn'), imagePng: PngDataUrlSchema }).strict(),
      z.object({ method: z.literal('typed'), typedName: z.string().trim().min(1).max(200) }).strict(),
    ]),
    consent: z.object({ version: z.literal(SIGNER_CONSENT_VERSION), accepted: z.literal(true) }).strict(),
    /** The hash the page showed, so nobody signs a document other than the one they read. */
    documentSha256: Sha256Schema,
  })
  .strict();
export type SubmitSignatureInput = z.infer<typeof SubmitSignatureSchema>;

export const DeclineSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();
export type DeclineInput = z.infer<typeof DeclineSchema>;

// --- webhooks -----------------------------------------------------------------

export const WebhookEventTypeSchema = z.enum([
  'request.sent',
  'request.viewed',
  'request.signer_signed',
  'request.completed',
  'request.declined',
  'request.voided',
  'request.expired',
]);
export type WebhookEventType = z.infer<typeof WebhookEventTypeSchema>;

export const CreateWebhookEndpointSchema = z
  .object({
    url: z.url({ protocol: /^https$/ }).max(2000),
    events: z.array(WebhookEventTypeSchema).min(1),
  })
  .strict();
export type CreateWebhookEndpointInput = z.infer<typeof CreateWebhookEndpointSchema>;

export const WebhookEndpointSchema = z.object({
  id: idSchema('webhookEndpoint'),
  url: z.string(),
  events: z.array(WebhookEventTypeSchema),
  createdAt: IsoInstantSchema,
});
export type WebhookEndpoint = z.infer<typeof WebhookEndpointSchema>;

/**
 * The body posted to a webhook endpoint. It is signed the Standard Webhooks way:
 * headers `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64>`,
 * where the signature is HMAC-SHA256 over `{id}.{timestamp}.{raw body}`.
 *
 * A secret is `whsec_` followed by base64, and the HMAC key is the decoded bytes.
 * While a rotated secret is still valid the header holds both signatures,
 * separated by a space. `webhook-id` stays the same across retries.
 * `examples/outside-client/client.mjs` shows the receiving side.
 */
export const WebhookEventSchema = z.object({
  id: idSchema('event'),
  type: WebhookEventTypeSchema,
  occurredAt: IsoInstantSchema,
  data: z.object({
    requestId: idSchema('request'),
    status: RequestStatusSchema,
    signerId: idSchema('signer').nullable(),
    metadata: MetadataSchema,
  }),
});
export type WebhookEvent = z.infer<typeof WebhookEventSchema>;
