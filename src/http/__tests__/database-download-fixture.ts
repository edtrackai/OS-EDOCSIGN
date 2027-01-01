import { createHash,randomBytes } from 'node:crypto';
import { integration } from '../../__tests__/integration-fixture.js';
import { SENDER_CONFIRMATION, LIMITS } from '../../contract/index.js';
import { realIds } from '../../lifecycle/index.js';

export async function databaseDownload(size=LIMITS.presentedBytes){
  const f=await integration();
  const service=await f.start(false);
  const account=await f.account(service);
  const caller=(await service.keys.authenticate(account.apiKey))!;
  const bytes=randomBytes(size);
  const expected=createHash('sha256').update(bytes).digest('hex');
  const id=realIds.next('document');
  await f.db.blobs.put(caller.accountId,id+'.presented',bytes);
  await f.db.blobs.put(caller.accountId,id,f.bytes);
  await f.db.store.forAccount(caller.accountId,tx=>tx.insertDocument({
    id,accountId:caller.accountId,filename:'large.pdf',byteSize:f.bytes.byteLength,pages:[{widthPt:600,heightPt:800}],
    sha256:createHash('sha256').update(f.bytes).digest('hex'),presentedSha256:expected,
    createdAt:new Date().toISOString(),blobKey:id,presentedBlobKey:id+'.presented',
  }));
  async function create(send=true){
    return account.client.createRequest({
      documentId:id,title:'Agreement',senderName:'Sender',send,
      signers:[{key:'one',name:'Signer',email:'signer@example.com',order:1}],
      senderConfirmation:{version:SENDER_CONFIRMATION.version,accepted:true,confirmedBy:'Sender'},
    });
  }
  return {f,service,account,caller,id,size,expected,create};
}
