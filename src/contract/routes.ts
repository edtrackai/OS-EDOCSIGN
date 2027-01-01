/**
 * Every address the service answers on. The API, the pages, the emails and the
 * OpenAPI file all read this list, so they cannot drift apart.
 */
import type { ApiScope, IdKind } from './model.js';

interface ApiRoute {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  scope: ApiScope;
  /** Success status. */
  status: 200 | 201 | 204;
  /** Needs an `Idempotency-Key` header, so a retry cannot create a second one. */
  idempotent?: true;
}

/** Called by other software with `Authorization: Bearer <api key>`. */
export const API_ROUTES = {
  /** Body is the raw PDF (`application/pdf`). The file name comes in `?filename=`. */
  uploadDocument: { method: 'POST', path: '/v1/documents', scope: 'documents:write', status: 201, idempotent: true },
  getDocument: { method: 'GET', path: '/v1/documents/:documentId', scope: 'documents:read', status: 200 },

  createRequest: { method: 'POST', path: '/v1/signature-requests', scope: 'requests:write', status: 201, idempotent: true },
  listRequests: { method: 'GET', path: '/v1/signature-requests', scope: 'requests:read', status: 200 },
  getRequest: { method: 'GET', path: '/v1/signature-requests/:requestId', scope: 'requests:read', status: 200 },
  replacePlacement: { method: 'PUT', path: '/v1/signature-requests/:requestId/placement', scope: 'requests:write', status: 200 },
  createPlacementSession: { method: 'POST', path: '/v1/signature-requests/:requestId/placement-session', scope: 'requests:write', status: 201 },
  sendRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/send', scope: 'requests:write', status: 200 },
  resendRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/resend', scope: 'requests:write', status: 200 },
  voidRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/void', scope: 'requests:write', status: 200 },
  listEvidence: { method: 'GET', path: '/v1/signature-requests/:requestId/evidence', scope: 'requests:read', status: 200 },
  /** `file` is `original`, `presented`, `sealed`, `certificate` or `proof`. */
  readFile: { method: 'GET', path: '/v1/signature-requests/:requestId/files/:file', scope: 'requests:read', status: 200 },

  createWebhookEndpoint: { method: 'POST', path: '/v1/webhook-endpoints', scope: 'webhooks:manage', status: 201 },
  listWebhookEndpoints: { method: 'GET', path: '/v1/webhook-endpoints', scope: 'webhooks:manage', status: 200 },
  deleteWebhookEndpoint: { method: 'DELETE', path: '/v1/webhook-endpoints/:endpointId', scope: 'webhooks:manage', status: 204 },
  /** Optional RotateWebhookSecretSchema body. Omitting it keeps the normal overlap. */
  rotateWebhookSecret: { method: 'POST', path: '/v1/webhook-endpoints/:endpointId/rotate-secret', scope: 'webhooks:manage', status: 200 },
} as const satisfies Record<string, ApiRoute>;
export type ApiRouteName = keyof typeof API_ROUTES;

/**
 * Called by our own pages with `Authorization: Bearer <link token>`. No cookies
 * and no cross-origin access.
 */
export const LINK_ROUTES = {
  signingOutcome: { method: 'GET', path: '/link/sign/:requestId/outcome', status: 200 },
  openSigning: { method: 'GET', path: '/link/sign/:requestId', status: 200 },
  readSigningDocument: { method: 'GET', path: '/link/sign/:requestId/document', status: 200 },
  submitSignature: { method: 'POST', path: '/link/sign/:requestId', status: 204 },
  decline: { method: 'POST', path: '/link/sign/:requestId/decline', status: 204 },
  openPlacement: { method: 'GET', path: '/link/place/:requestId', status: 200 },
  readPlacementDocument: { method: 'GET', path: '/link/place/:requestId/document', status: 200 },
  /** The body is SavePlacementSchema, including the current revision. */
  savePlacement: { method: 'PUT', path: '/link/place/:requestId', status: 200 },
  /** Empty body. Refreshes the active placement session and returns PlacementView. */
  keepPlacement: { method: 'POST', path: '/link/place/:requestId/keep', status: 200 },
  openFiles: { method: 'GET', path: '/link/files/:requestId', status: 200 },
  /** Only sealed, certificate or proof. */
  readSignedFile: { method: 'GET', path: '/link/files/:requestId/:file', status: 200 },
} as const;
export type LinkRouteName = keyof typeof LINK_ROUTES;

export const PAGE_ROUTES = {
  sign: '/sign/:requestId',
  place: '/place/:requestId',
  files: '/files/:requestId',
  assets: '/assets',
} as const;

export const SYSTEM_ROUTES = {
  /** The process is up. */
  health: '/healthz',
  /** The database answers too. */
  ready: '/readyz',
  openapi: '/openapi.json',
  proofKeys: '/.well-known/esign-proof-keys.json',
} as const;

/** Lists return `Page<T>`. A single record is returned as itself, and errors as `ErrorBody`. */
export const REQUEST_ID_HEADER = 'x-request-id';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/**
 * The link put in an email. The token goes after `#`, which browsers never send to
 * a server, so it stays out of access logs and referrers.
 */
export function pageUrl(baseUrl: string, page: 'sign' | 'place' | 'files', requestId: string, token: string): string {
  const url = new URL(PAGE_ROUTES[page].replace(':requestId', encodeURIComponent(requestId)), baseUrl);
  url.hash = new URLSearchParams({ t: token }).toString();
  return url.toString();
}

/** Which kind of id each path parameter holds. */
export const PATH_ID_KINDS = {
  documentId: 'document',
  requestId: 'request',
  endpointId: 'webhookEndpoint',
} as const satisfies Record<string, IdKind>;
