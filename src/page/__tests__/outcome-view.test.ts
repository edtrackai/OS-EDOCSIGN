import {expect,it} from 'vitest';
import {outcomePresentation} from '../client/outcome-view.js';
import {SigningOutcomeSchema,type SigningOutcome} from '../../contract/index.js';
const base:SigningOutcome={title:'Agreement',senderName:'Sender',signerName:'Signer',signerStatus:'signed',signedAt:'2026-01-01T12:00:00Z',declinedAt:null,requestStatus:'in_progress',endedAt:null,completionFailed:false};
it('shows the current outcome instead of a remembered signature',()=>{
  expect(outcomePresentation(base)?.message).toContain('Waiting for other signers');
  expect(outcomePresentation({...base,requestStatus:'completed'})?.title).toBe('Document completed');
  expect(outcomePresentation({...base,requestStatus:'expired'})?.title).toBe('Request expired');
  expect(outcomePresentation({...base,requestStatus:'declined',signerStatus:'declined',signedAt:null})?.title).toBe('Decline recorded');
  expect(outcomePresentation({...base,requestStatus:'declined'})?.message).toContain('Another signer declined');
  expect(outcomePresentation({...base,signerStatus:'viewed',signedAt:null})).toBeNull();
});

it.each([
  ['completing',false,'Signature recorded','Everyone has signed. The files are being prepared. You will get an email with a link to them, so you can close this page.'],
  ['completing',true,'Signature recorded','Everyone has signed, but the signed PDF could not be produced yet. You do not need to sign again. Contact the sender for more information.'],
  ['voided',true,'Request ended','The signed PDF could not be produced. The request ended on 2 Jan 2026, 12:00 UTC. Contact the sender for more information.'],
  ['voided',false,'Request cancelled','The request was cancelled on 2 Jan 2026, 12:00 UTC. Contact the sender for more information.'],
] as const)('presents the agreed outcome for %s, failed=%s',(requestStatus,completionFailed,title,message)=>{
  expect(outcomePresentation({...base,requestStatus,completionFailed,endedAt:'2026-01-02T12:00:00Z'})).toEqual({title,message:'You signed on 1 Jan 2026, 12:00 UTC. '+message});
});
it('does not invent a date or signature for an unsigned cancellation',()=>{
  expect(outcomePresentation({...base,requestStatus:'voided',signerStatus:'viewed',signedAt:null})).toEqual({title:'Request cancelled',message:'The request was cancelled. Contact the sender for more information.'});
});

it('requires a boolean completion failure field on the outcome',()=>{
  expect(SigningOutcomeSchema.parse(base)).toEqual(base);
  expect(SigningOutcomeSchema.safeParse({...base,completionFailed:undefined}).success).toBe(false);
  expect(SigningOutcomeSchema.safeParse({...base,completionFailed:'true'}).success).toBe(false);
});
