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
  /** The PDF as it is signed, also when no request uses it, as with a template. */
  readDocumentFile: { method: 'GET', path: '/v1/documents/:documentId/file', scope: 'documents:read', status: 200 },

  createRequest: { method: 'POST', path: '/v1/signature-requests', scope: 'requests:write', status: 201, idempotent: true },
  listRequests: { method: 'GET', path: '/v1/signature-requests', scope: 'requests:read', status: 200 },
  getRequest: { method: 'GET', path: '/v1/signature-requests/:requestId', scope: 'requests:read', status: 200 },
  replacePlacement: { method: 'PUT', path: '/v1/signature-requests/:requestId/placement', scope: 'requests:write', status: 200 },
  createPlacementSession: { method: 'POST', path: '/v1/signature-requests/:requestId/placement-session', scope: 'requests:write', status: 201 },
  sendRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/send', scope: 'requests:write', status: 200 },
  resendRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/resend', scope: 'requests:write', status: 200 },
  /** Starts, changes or stops the automatic reminders of a draft or of a request in progress. */
  changeReminders: { method: 'PUT', path: '/v1/signature-requests/:requestId/reminders', scope: 'requests:write', status: 200 },
  voidRequest: { method: 'POST', path: '/v1/signature-requests/:requestId/void', scope: 'requests:write', status: 200 },
  listEvidence: { method: 'GET', path: '/v1/signature-requests/:requestId/evidence', scope: 'requests:read', status: 200 },
  /** `file` is `original`, `presented`, `sealed`, `certificate` or `proof`. */
  readFile: { method: 'GET', path: '/v1/signature-requests/:requestId/files/:file', scope: 'requests:read', status: 200 },

  createTemplate: { method: 'POST', path: '/v1/templates', scope: 'templates:write', status: 201, idempotent: true },
  /** Everything in the account, also what was put away, without the roles and boxes. */
  listTemplates: { method: 'GET', path: '/v1/templates', scope: 'templates:read', status: 200 },
  /** The newest version, or the one in `?version=`. */
  getTemplate: { method: 'GET', path: '/v1/templates/:templateId', scope: 'templates:read', status: 200 },
  /** A change is a new version. Earlier ones stay as they are. */
  saveTemplate: { method: 'POST', path: '/v1/templates/:templateId/versions', scope: 'templates:write', status: 201, idempotent: true },
  archiveTemplate: { method: 'POST', path: '/v1/templates/:templateId/archive', scope: 'templates:write', status: 200 },
  restoreTemplate: { method: 'POST', path: '/v1/templates/:templateId/restore', scope: 'templates:write', status: 200 },
  /** The same as `createRequest`, with the document, the roles and the boxes of a template. */
  createRequestFromTemplate: { method: 'POST', path: '/v1/signature-requests/from-template', scope: 'requests:write', status: 201, idempotent: true },

  /** One template to many people. With `check: true` it only checks and answers 200. */
  createBatch: { method: 'POST', path: '/v1/batches', scope: 'requests:write', status: 201, idempotent: true },
  getBatch: { method: 'GET', path: '/v1/batches/:batchId', scope: 'requests:read', status: 200 },
  listBatchRows: { method: 'GET', path: '/v1/batches/:batchId/rows', scope: 'requests:read', status: 200 },
  /** Nothing more is sent after the answer. What was sent stays valid. */
  stopBatch: { method: 'POST', path: '/v1/batches/:batchId/stop', scope: 'requests:write', status: 200 },
  /** Sends what did not go out. Never makes a second request for a row. */
  continueBatch: { method: 'POST', path: '/v1/batches/:batchId/continue', scope: 'requests:write', status: 200 },

  /** Makes the account of one customer, or gives it a new name. Only for a key that serves a whole product. */
  saveAccount: { method: 'PUT', path: '/v1/accounts/:accountReference', scope: 'accounts:manage', status: 200 },
  /** Where the account stands. Also works with the account's id, which is the only way after it was erased. */
  getAccount: { method: 'GET', path: '/v1/accounts/:accountReference', scope: 'accounts:manage', status: 200 },
  /** Nothing new from now on. `reopenAccount` takes that and a planned erase back. */
  closeAccount: { method: 'POST', path: '/v1/accounts/:accountReference/close', scope: 'accounts:manage', status: 200 },
  reopenAccount: { method: 'POST', path: '/v1/accounts/:accountReference/reopen', scope: 'accounts:manage', status: 200 },
  /** Plans it. The service does it when the time has come. */
  eraseAccount: { method: 'POST', path: '/v1/accounts/:accountReference/erase', scope: 'accounts:manage', status: 200 },

  /** The logo and the colour of the account, for the pages and emails that its signers see. */
  getLook: { method: 'GET', path: '/v1/account/look', scope: 'look:manage', status: 200 },
  saveLook: { method: 'PUT', path: '/v1/account/look', scope: 'look:manage', status: 200 },
  /** The language for the people who sign, in every new request that does not say another one. */
  getAccountLanguage: { method: 'GET', path: '/v1/account/language', scope: 'look:manage', status: 200 },
  saveAccountLanguage: { method: 'PUT', path: '/v1/account/language', scope: 'look:manage', status: 200 },
  /** Body is the raw picture (`image/png`). */
  saveLogo: { method: 'PUT', path: '/v1/account/look/logo', scope: 'look:manage', status: 200 },
  deleteLogo: { method: 'DELETE', path: '/v1/account/look/logo', scope: 'look:manage', status: 204 },

  /** Opens the office screens for one of the caller's users. Call it from a server, never from a browser. */
  createOfficeSession: { method: 'POST', path: '/v1/office-sessions', scope: 'sessions:create', status: 201 },
  confirmOfficeSessions: { method: 'POST', path: '/v1/office-sessions/confirm', scope: 'sessions:create', status: 200 },
  endOfficeSessions: { method: 'POST', path: '/v1/office-sessions/end', scope: 'sessions:create', status: 200 },

  createWebhookEndpoint: { method: 'POST', path: '/v1/webhook-endpoints', scope: 'webhooks:manage', status: 201 },
  listWebhookEndpoints: { method: 'GET', path: '/v1/webhook-endpoints', scope: 'webhooks:manage', status: 200 },
  deleteWebhookEndpoint: { method: 'DELETE', path: '/v1/webhook-endpoints/:endpointId', scope: 'webhooks:manage', status: 204 },
  /** Optional RotateWebhookSecretSchema body. Omitting it keeps the normal overlap. */
  rotateWebhookSecret: { method: 'POST', path: '/v1/webhook-endpoints/:endpointId/rotate-secret', scope: 'webhooks:manage', status: 200 },
} as const satisfies Record<string, ApiRoute>;
export type ApiRouteName = keyof typeof API_ROUTES;
/** They name the account in their address, so they work without the header that names it. */
export const ACCOUNT_ROUTES: ReadonlySet<string> = new Set<ApiRouteName>(['saveAccount', 'getAccount', 'closeAccount', 'reopenAccount', 'eraseAccount']);
/** Everything that only reads, and what ends something. A new call is refused in a closed account unless it is named here. */
const endsSomething: ReadonlySet<string> = new Set<ApiRouteName>(['voidRequest', 'stopBatch', 'endOfficeSessions', 'deleteWebhookEndpoint']);
export const worksWhenClosed = (name: ApiRouteName) => API_ROUTES[name].method === 'GET' || ACCOUNT_ROUTES.has(name) || endsSomething.has(name);

/**
 * Called by our own pages with `Authorization: Bearer <link token>`. No cookies
 * and no cross-origin access.
 */
export const LINK_ROUTES = {
  signingOutcome: { method: 'GET', path: '/link/sign/:requestId/outcome', status: 200 },
  signingLogo: { method: 'GET', path: '/link/sign/:requestId/logo', status: 200 },
  openSigning: { method: 'GET', path: '/link/sign/:requestId', status: 200 },
  readSigningDocument: { method: 'GET', path: '/link/sign/:requestId/document', status: 200 },
  /** Gives back what would be printed for what the signer typed so far. Saves nothing. */
  previewAnswers: { method: 'POST', path: '/link/sign/:requestId/answers', status: 200 },
  /** Stores the language that the signer chose, and gives back what they agree to in it. */
  chooseLanguage: { method: 'PUT', path: '/link/sign/:requestId/language', status: 200 },
  submitSignature: { method: 'POST', path: '/link/sign/:requestId', status: 204 },
  decline: { method: 'POST', path: '/link/sign/:requestId/decline', status: 204 },
  placementLogo: { method: 'GET', path: '/link/place/:requestId/logo', status: 200 },
  openPlacement: { method: 'GET', path: '/link/place/:requestId', status: 200 },
  readPlacementDocument: { method: 'GET', path: '/link/place/:requestId/document', status: 200 },
  /** The body is SavePlacementSchema, including the current revision. */
  savePlacement: { method: 'PUT', path: '/link/place/:requestId', status: 200 },
  /** Empty body. Refreshes the active placement session and returns PlacementView. */
  keepPlacement: { method: 'POST', path: '/link/place/:requestId/keep', status: 200 },
  /** Before the files, because `logo` is none of them. */
  filesLogo: { method: 'GET', path: '/link/files/:requestId/logo', status: 200 },
  openFiles: { method: 'GET', path: '/link/files/:requestId', status: 200 },
  /** Only sealed, certificate or proof. */
  readSignedFile: { method: 'GET', path: '/link/files/:requestId/:file', status: 200 },
} as const;
export type LinkRouteName = keyof typeof LINK_ROUTES;

/**
 * Only with SIGN_IN=email; otherwise these addresses do not exist. Called by our own pages, and refused for pages of anybody else.
 */
export const SIGN_IN_ROUTES = {
  /** The same answer for every address. */
  askSignInCode: { method: 'POST', path: '/sign-in/code', status: 202 },
  /** Uses up the code and sets the cookie. `stage` is `set_up` for a manager, who has to set up a device first. */
  enterSignInCode: { method: 'POST', path: '/sign-in/enter', status: 200 },
  /** Reads the cookie, like everything below. Gives the token that the screens keep in memory, or says that a device has to be set up first. */
  openSignIn: { method: 'POST', path: '/sign-in/open', status: 201 },
  /** Ends the sign-in on the server. */
  endSignIn: { method: 'POST', path: '/sign-in/out', status: 204 },
  /** A new device: the first one with a setup code, a further one after a confirmation. */
  startDevice: { method: 'POST', path: '/sign-in/device/start', status: 200 },
  saveDevice: { method: 'POST', path: '/sign-in/device', status: 201 },
  /** Signing in with a device. Needs no address and no cookie from before. */
  startDeviceSignIn: { method: 'POST', path: '/sign-in/with-device/start', status: 200 },
  enterWithDevice: { method: 'POST', path: '/sign-in/with-device', status: 200 },
  /** The same device again, for changes of people. */
  startConfirmation: { method: 'POST', path: '/sign-in/confirm/start', status: 200 },
  confirmWithDevice: { method: 'POST', path: '/sign-in/confirm', status: 204 },
} as const;
export type SignInRouteName = keyof typeof SIGN_IN_ROUTES;

/** Only with SIGN_IN=email, and only for managers who signed in here. With the token of the office screens, like those. */
export const PEOPLE_ROUTES = {
  listPeople: { method: 'GET', path: '/office/people', status: 200 },
  addPerson: { method: 'POST', path: '/office/people', status: 201 },
  removePerson: { method: 'POST', path: '/office/people/:memberId/remove', status: 204 },
  changePersonRole: { method: 'POST', path: '/office/people/:memberId/role', status: 200 },
  newPersonDevice: { method: 'POST', path: '/office/people/:memberId/new-device', status: 200 },
} as const;
export type PeopleRouteName = keyof typeof PEOPLE_ROUTES;

/**
 * Called by our own office screens with `Authorization: Bearer <office session token>`.
 * They are part of the page, not of the public API, and can change with it.
 */
export const OFFICE_ROUTES = {
  /** The body is the one-time code. Every other route needs the token this returns. */
  startOffice: { method: 'POST', path: '/office/session', status: 201 },
  openOffice: { method: 'GET', path: '/office/session', status: 200 },
  officeLogo: { method: 'GET', path: '/office/logo', status: 200 },
  endOffice: { method: 'DELETE', path: '/office/session', status: 204 },
  /** Makes the draft that the session was opened with. Without an idempotency key, pressing the same button again finds the same one. */
  openOfficeStart: { method: 'POST', path: '/office/session/start', status: 200 },
  uploadOfficeDocument: { method: 'POST', path: '/office/documents', status: 201 },
  createOfficeDraft: { method: 'POST', path: '/office/requests', status: 201 },
  listOfficeRequests: { method: 'GET', path: '/office/requests', status: 200 },
  getOfficeRequest: { method: 'GET', path: '/office/requests/:requestId', status: 200 },
  openOfficePlacement: { method: 'GET', path: '/office/requests/:requestId/placement', status: 200 },
  saveOfficePlacement: { method: 'PUT', path: '/office/requests/:requestId/placement', status: 200 },
  sendOfficeRequest: { method: 'POST', path: '/office/requests/:requestId/send', status: 200 },
  resendOfficeRequest: { method: 'POST', path: '/office/requests/:requestId/resend', status: 200 },
  changeOfficeReminders: { method: 'PUT', path: '/office/requests/:requestId/reminders', status: 200 },
  voidOfficeRequest: { method: 'POST', path: '/office/requests/:requestId/void', status: 200 },
  listOfficeEvidence: { method: 'GET', path: '/office/requests/:requestId/evidence', status: 200 },
  /** Everybody sees the templates that can be used. Only a manager can do the rest. */
  listOfficeTemplates: { method: 'GET', path: '/office/templates', status: 200 },
  getOfficeTemplate: { method: 'GET', path: '/office/templates/:templateId', status: 200 },
  createOfficeTemplate: { method: 'POST', path: '/office/templates', status: 201 },
  saveOfficeTemplate: { method: 'POST', path: '/office/templates/:templateId/versions', status: 201 },
  archiveOfficeTemplate: { method: 'POST', path: '/office/templates/:templateId/archive', status: 200 },
  restoreOfficeTemplate: { method: 'POST', path: '/office/templates/:templateId/restore', status: 200 },
  createOfficeDraftFromTemplate: { method: 'POST', path: '/office/requests/from-template', status: 201 },
  /** Checks a table. Without a mistake it is kept for a day, and nothing is sent before `sendOfficeBatch`. */
  checkOfficeBatch: { method: 'POST', path: '/office/batches', status: 200 },
  listOfficeBatches: { method: 'GET', path: '/office/batches', status: 200 },
  /** With all of its rows. */
  getOfficeBatch: { method: 'GET', path: '/office/batches/:batchId', status: 200 },
  /** The finished document of one row, made only for the look. */
  readOfficeBatchDocument: { method: 'GET', path: '/office/batches/:batchId/rows/:row/document', status: 200 },
  sendOfficeBatch: { method: 'POST', path: '/office/batches/:batchId/send', status: 200 },
  stopOfficeBatch: { method: 'POST', path: '/office/batches/:batchId/stop', status: 200 },
  continueOfficeBatch: { method: 'POST', path: '/office/batches/:batchId/continue', status: 200 },
  /** The PDF for placing the boxes of a template. Only for managers: everybody else reads files through their own requests. */
  readOfficeDocument: { method: 'GET', path: '/office/documents/:documentId/file', status: 200 },
  readOfficeFile: { method: 'GET', path: '/office/requests/:requestId/files/:file', status: 200 },
} as const;
export type OfficeRouteName = keyof typeof OFFICE_ROUTES;

export const PAGE_ROUTES = {
  /** Only with SIGN_IN=email. */
  signIn: '/',
  office: '/office',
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
export function pageUrl(baseUrl: string, page: 'sign' | 'place' | 'files', requestId: string, token: string, language?: string): string {
  const url = new URL(PAGE_ROUTES[page].replace(':requestId', encodeURIComponent(requestId)), baseUrl);
  // For a page that cannot tell who opened it, such as the one for a link that no longer works.
  if (language) url.searchParams.set('language', language);
  url.hash = new URLSearchParams({ t: token }).toString();
  return url.toString();
}

/** The link to the office screens. The code goes after `#`, like the token above. `tells` says that the screens tell the page around them when they are there. */
export function officeUrl(baseUrl: string, code: string): string {
  const url = new URL(PAGE_ROUTES.office, baseUrl);
  url.hash = new URLSearchParams({ c: code, tells: '1' }).toString();
  return url.toString();
}

/** Names the customer's account on every call with an `accounts:manage` key, except the one that makes it. */
export const ACCOUNT_HEADER = 'X-Signing-Account';

/** Which kind of id each path parameter holds. */
export const PATH_ID_KINDS = {
  documentId: 'document',
  requestId: 'request',
  endpointId: 'webhookEndpoint',
  templateId: 'template',
  batchId: 'batch',
} as const satisfies Record<string, IdKind>;
