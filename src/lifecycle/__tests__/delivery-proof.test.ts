import {expect,it} from 'vitest';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION,ProofSchema,ProofPayloadSchema} from '../../contract/index.js';
import {fixture,origin,collect} from './fixture.js';
import {createHash,createPublicKey,verify} from 'node:crypto';

it.skipIf(!databaseUrl)('records delivery before releasing the final piece and rejects signatures before delivery',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    const t=f.token(0);
    await f.service.openSigning(r.id,t,origin);
    const input:import('../../contract/index.js').SubmitSignatureInput={signature:{method:'typed' as const,typedName:'Signer 0'},consent:{version:SIGNER_CONSENT_VERSION,accepted:true as const},documentSha256:f.doc.presentedSha256,printedDate:'2026-01-01 UTC'};
    await expect(f.service.submitSignature(r.id,t,input,origin)).rejects.toMatchObject({code:'document_not_opened'});
    const file=await f.service.readSigningDocument(r.id,t,origin);
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='document_delivered')).toBe(false);
    const iterator=file.pieces[Symbol.asyncIterator]();
    expect((await iterator.next()).done).toBe(false);
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='document_delivered')).toBe(true);
    await f.service.submitSignature(r.id,t,input,origin);
    f.advance(120000);
    await f.finalise(r.id);
    const completed=await f.service.getRequest(f.caller,r.id);
    const proofBytes=await collect(await f.service.readFile(f.caller,r.id,'proof'));
    const proof=ProofSchema.parse(JSON.parse(proofBytes.toString()));
    const raw=Buffer.from(f.proofSigner.keys()[0]!.publicKey,'base64url');
    const publicKey=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),raw]),format:'der',type:'spki'});
    expect(verify(null,Buffer.from(proof.payload,'base64url'),publicKey,Buffer.from(proof.signature,'base64url'))).toBe(true);
    const payload=ProofPayloadSchema.parse(JSON.parse(Buffer.from(proof.payload,'base64url').toString()));
    expect(payload.completedAt).toBe(completed.completedAt);
    expect(payload.sealedSha256).toBe(completed.hashes.sealed);
    expect(createHash('sha256').update(proofBytes).digest('hex')).toBe(completed.hashes.proof);
    const events=await f.service.listEvidence(f.caller,r.id);
    expect(events.filter(e=>e.type==='link_opened')).toHaveLength(1);
    expect(events.find(e=>e.type==='signed')?.signature?.typedName).toBe('Signer 0');
    expect(events.find(e=>e.type==='completed')?.files).toEqual({sealedSha256:completed.hashes.sealed,certificateSha256:completed.hashes.certificate});
  }finally{await f.db.close();}
});

it.skipIf(!databaseUrl)('a replaced link cannot release its held last piece',async()=>{
  const f=await fixture();
  try{
    const r=await f.create([1]);await f.invite();
    const old=f.token(0);
    const file=await f.service.readSigningDocument(r.id,old,origin);
    f.advance(60000);
    await f.service.resendRequest(f.caller,r.id,origin);
    await expect(file.pieces[Symbol.asyncIterator]().next()).rejects.toMatchObject({code:'link_invalid'});
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='document_delivered')).toBe(false);
  }finally{await f.db.close();}
});
