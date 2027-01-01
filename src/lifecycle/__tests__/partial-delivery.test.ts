import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {CreateSignatureRequestSchema,LIMITS,SENDER_CONFIRMATION,SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('requires the final piece of a multi-piece download before signing',async()=>{
  const f=await fixture();
  try{
    const doc=await f.service.uploadDocument(f.caller,{filename:'large.pdf',bytes:Buffer.alloc(LIMITS.downloadPieceBytes+17,65)});
    const r=await f.service.createRequest(f.caller,CreateSignatureRequestSchema.parse({
      documentId:doc.id,title:'Agreement',senderName:'Sender',send:true,
      signers:[{key:'one',name:'Signer',email:'signer@example.com'}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    }),origin);
    await f.invite();
    const token=f.token(0),view=await f.service.openSigning(r.id,token,origin);
    const submission={signature:{method:'typed',typedName:view.signerName},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate} as const;
    const iterator=(await f.service.readSigningDocument(r.id,token,origin)).pieces[Symbol.asyncIterator]();
    try{
      expect((await iterator.next()).value?.byteLength).toBe(LIMITS.downloadPieceBytes);
      expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='document_delivered')).toBe(false);
      await expect(f.service.submitSignature(r.id,token,submission,origin)).rejects.toMatchObject({code:'document_not_opened'});
      expect((await iterator.next()).value?.byteLength).toBe(17);
      await f.service.submitSignature(r.id,token,submission,origin);
    }finally{await iterator.return?.();}
  }finally{await f.db.close();}
});
