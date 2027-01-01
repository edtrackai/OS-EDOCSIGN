import {expect,it} from 'vitest';
import {ERROR_DEFINITIONS,LINK_ROUTES,SigningOutcomeSchema,SavePlacementSchema,SubmitSignatureSchema,SIGNER_CONSENT_VERSION,nameDifferenceStatement} from '../index.js';

it('exposes only the outcome of the newest signing link',()=>{
  expect(LINK_ROUTES.signingOutcome).toEqual({method:'GET',path:'/link/sign/:requestId/outcome',status:200});
  const outcome={title:'Agreement',senderName:'Sender',signerName:'Signer',signerStatus:'signed',signedAt:'2026-12-31T00:00:00Z',declinedAt:null,requestStatus:'voided',endedAt:'2026-12-31T00:01:00Z',completionFailed:false};
  expect(SigningOutcomeSchema.parse(outcome)).toEqual(outcome);
  expect(SigningOutcomeSchema.safeParse({...outcome,completionFailed:undefined}).success).toBe(false);
  expect(SigningOutcomeSchema.parse({...outcome,completionFailed:true}).completionFailed).toBe(true);
  expect(SigningOutcomeSchema.safeParse({...outcome,token:'private'}).success).toBe(false);
});

it('requires a nonnegative placement revision and rejects extra properties',()=>{
  const input={revision:2,placement:{mode:'signature_page'}};
  expect(SavePlacementSchema.parse(input)).toEqual(input);
  for(const revision of [-1,1.5,undefined])expect(SavePlacementSchema.safeParse({...input,revision}).success).toBe(false);
  expect(SavePlacementSchema.safeParse({...input,extra:true}).success).toBe(false);
  expect(ERROR_DEFINITIONS.placement_changed.status).toBe(409);
});

it('requires the displayed date and supplies the confirmation wording',()=>{
  const input={signature:{method:'typed',typedName:'Other',nameDifferenceAccepted:true},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:'a'.repeat(64),printedDate:'2026-12-31 UTC'};
  expect(SubmitSignatureSchema.parse(input)).toEqual(input);
  expect(SubmitSignatureSchema.safeParse({...input,printedDate:undefined}).success).toBe(false);
  expect(ERROR_DEFINITIONS.date_changed.status).toBe(409);
  expect(nameDifferenceStatement('Invited name')).toContain('(Invited name)');
});
