import { expect, it } from 'vitest';
import {
  ERROR_DEFINITIONS, LIMITS, LINK_ROUTES, PAGE_ROUTES, SYSTEM_ROUTES, EvidenceTypeSchema,
  RequestFileSchema, WebhookEventTypeSchema, ProofPayloadSchema, RotateWebhookSecretSchema,
  SubmitSignatureSchema, SIGNER_CONSENT_VERSION, pageUrl, PageInfoSchema, ProofSchema, ProofKeysSchema,
} from '../index.js';

it('publishes the agreed limits and refusal codes', () => {
  expect(LIMITS).toMatchObject({pageSidePt:5000,resendWaitSeconds:60,emailsPerRecipientPerDay:20,
    placementIdleMinutes:60,placementMaxHours:12,filesLinkDays:90});
  expect(ERROR_DEFINITIONS.document_page_too_large.status).toBe(422);
  expect(ERROR_DEFINITIONS.document_not_opened.status).toBe(409);
  expect(ERROR_DEFINITIONS.typed_name_differs.status).toBe(422);
  expect(ERROR_DEFINITIONS.email_limit.status).toBe(429);
  expect(PageInfoSchema.safeParse({widthPt:5000,heightPt:5000}).success).toBe(true);
  expect(PageInfoSchema.safeParse({widthPt:5001,heightPt:5000}).success).toBe(false);
});

it('distinguishes opening a link, delivering its document and failed completion', () => {
  expect(EvidenceTypeSchema.safeParse('viewed').success).toBe(false);
  for(const type of ['link_opened','document_delivered','placement_changed','completion_failed'])
    expect(EvidenceTypeSchema.safeParse(type).success).toBe(true);
  expect(WebhookEventTypeSchema.safeParse('request.viewed').success).toBe(true);
  expect(WebhookEventTypeSchema.safeParse('request.completion_failed').success).toBe(true);
});

it('requires an explicit true value when accepting a different typed name', () => {
  const base={consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:'a'.repeat(64),printedDate:'2026-12-31 UTC'};
  const signature={method:'typed',typedName:'Signer'};
  expect(SubmitSignatureSchema.safeParse({...base,signature}).success).toBe(true);
  expect(SubmitSignatureSchema.safeParse({...base,signature:{...signature,nameDifferenceAccepted:true}}).success).toBe(true);
  expect(SubmitSignatureSchema.safeParse({...base,signature:{...signature,nameDifferenceAccepted:false}}).success).toBe(false);
});

it('exposes the agreed proof and signer file routes without putting tokens in the path', () => {
  expect(RequestFileSchema.options).toEqual(['original','presented','sealed','certificate','proof']);
  expect(LINK_ROUTES.keepPlacement).toMatchObject({method:'POST',path:'/link/place/:requestId/keep'});
  expect(LINK_ROUTES.openFiles).toMatchObject({method:'GET',path:'/link/files/:requestId'});
  expect(LINK_ROUTES.readSignedFile).toMatchObject({method:'GET',path:'/link/files/:requestId/:file'});
  expect(PAGE_ROUTES.files).toBe('/files/:requestId');
  expect(Object.values(SYSTEM_ROUTES)).toContain('/.well-known/esign-proof-keys.json');
  const url=new URL(pageUrl('https://example.com','files','req_'+'a'.repeat(26),'sample-token'));
  expect(url.pathname).toBe('/files/req_'+'a'.repeat(26));
  expect(new URLSearchParams(url.hash.slice(1)).get('t')).toBe('sample-token');
});

it('checks all hashes in the versioned proof payload and defaults rotation to overlap', () => {
  const payload={version:1,requestId:'req_'+'a'.repeat(26),accountId:'acc_'+'b'.repeat(26),
    originalSha256:'a'.repeat(64),presentedSha256:'b'.repeat(64),sealedSha256:'c'.repeat(64),
    certificateSha256:'d'.repeat(64),completedAt:'2026-12-31T12:00:00Z'};
  expect(ProofPayloadSchema.parse(payload)).toEqual(payload);
  for(const field of ['originalSha256','presentedSha256','sealedSha256','certificateSha256'])
    expect(ProofPayloadSchema.safeParse({...payload,[field]:'not-a-hash'}).success).toBe(false);
  expect(ProofPayloadSchema.safeParse({...payload,version:2}).success).toBe(false);
  expect(RotateWebhookSecretSchema.parse({})).toEqual({revokePrevious:false});
  expect(RotateWebhookSecretSchema.parse({revokePrevious:true})).toEqual({revokePrevious:true});
});

it('accepts only Ed25519 proof envelopes and raw public key sizes',()=>{
  const keyId='a'.repeat(16);
  const proof={algorithm:'Ed25519',keyId,payload:Buffer.from('{}').toString('base64url'),signature:Buffer.alloc(64).toString('base64url')};
  expect(ProofSchema.parse(proof)).toEqual(proof);
  expect(ProofSchema.safeParse({...proof,algorithm:'HMAC'}).success).toBe(false);
  expect(ProofSchema.safeParse({...proof,signature:'a'}).success).toBe(false);
  const key={algorithm:'Ed25519',keyId,publicKey:Buffer.alloc(32).toString('base64url'),status:'retired'};
  expect(ProofKeysSchema.parse({keys:[key]})).toEqual({keys:[key]});
  expect(ProofKeysSchema.safeParse({keys:[{...key,publicKey:'a'}]}).success).toBe(false);
});
