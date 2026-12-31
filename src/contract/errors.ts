/**
 * Every error the service can return to a caller. The code is the stable part of
 * the contract; the message is a fixed English sentence and never carries
 * internal detail.
 */
export const ERROR_DEFINITIONS = {
  // 400: the request is malformed
  invalid_json: { status: 400, message: 'The request body is not valid JSON.' },
  invalid_request: { status: 400, message: 'The request did not pass validation.' },
  idempotency_key_required: { status: 400, message: 'An Idempotency-Key header is required.' },

  // 401 / 403: who is calling, and what the key may do
  unauthorized: { status: 401, message: 'A valid API key is required.' },
  insufficient_scope: { status: 403, message: 'This API key does not have the required scope.' },

  // 404: also returned for another account's records, so ids cannot be probed
  not_found: { status: 404, message: 'The requested record was not found.' },
  /** The one answer for every bad signing or placement link: wrong, used, replaced or expired. */
  link_invalid: { status: 404, message: 'This link is not valid or has expired.' },

  // 409: the record is not in a state that allows the action
  invalid_state: { status: 409, message: 'The request is not in a state that allows this action.' },
  not_your_turn: { status: 409, message: 'Another signer must sign first.' },
  idempotency_conflict: {
    status: 409,
    message: 'This Idempotency-Key was already used with a different request.',
  },
  idempotency_in_progress: {
    status: 409,
    message: 'A request with this Idempotency-Key is still being processed.',
  },
  not_ready: { status: 409, message: 'This file is not ready yet.' },

  // 413 / 415 / 422: the uploaded document cannot be used
  document_too_large: { status: 413, message: 'The document is larger than the allowed size.' },
  unsupported_media_type: { status: 415, message: 'Only application/pdf is accepted.' },
  document_unreadable: { status: 422, message: 'The document is not a readable PDF.' },
  document_encrypted: { status: 422, message: 'Password-protected PDFs cannot be signed.' },
  document_already_signed: {
    status: 422,
    message: 'This PDF already contains a digital signature, which stamping would break.',
  },
  document_too_many_pages: { status: 422, message: 'The document has too many pages.' },
  field_out_of_bounds: { status: 422, message: 'A field does not fit on its page.' },
  webhook_url_not_allowed: { status: 422, message: 'This webhook address is not allowed.' },

  // 429 / 500 / 503
  rate_limited: { status: 429, message: 'Too many requests. Try again later.' },
  internal_error: { status: 500, message: 'Something went wrong.' },
  unavailable: { status: 503, message: 'The service is temporarily unavailable.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

/** A field-level validation problem. `path` is dotted, for example `signers.0.email`. */
export interface ErrorIssue {
  path: string;
  message: string;
}

export interface ErrorBody {
  error: { code: ErrorCode; message: string; requestId?: string; issues?: ErrorIssue[] };
}

/** The only error type modules throw on purpose. Anything else becomes `internal_error`. */
export class EsignError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly issues: ErrorIssue[] | undefined;

  constructor(code: ErrorCode, options: { issues?: ErrorIssue[]; cause?: unknown } = {}) {
    super(ERROR_DEFINITIONS[code].message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'EsignError';
    this.code = code;
    this.status = ERROR_DEFINITIONS[code].status;
    this.issues = options.issues;
  }

  toBody(requestId?: string): ErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(requestId ? { requestId } : {}),
        ...(this.issues ? { issues: this.issues } : {}),
      },
    };
  }
}
