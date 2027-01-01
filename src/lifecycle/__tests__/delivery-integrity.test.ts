import {expect,it} from 'vitest';
import pg from 'pg';
import {databaseUrl} from '../../store/__tests__/database.js';
import {SIGNER_CONSENT_VERSION} from '../../contract/index.js';
import {fixture,origin} from './fixture.js';

it.skipIf(!databaseUrl)('withholds a corrupted document and records no complete release',async()=>{
  const f=await fixture();
  const admin=new pg.Client({connectionString:f.db.adminUrl});
  await admin.connect();
  try{
    const r=await f.create([1]);await f.invite();
    const token=f.token(0),view=await f.service.openSigning(r.id,token,origin);
    const changed=await admin.query("UPDATE esign.blobs SET bytes=set_byte(bytes,0,88) WHERE account_id=$1 AND id=(SELECT data->>'presentedBlobKey' FROM esign.documents WHERE account_id=$1 AND id=$2)",[f.caller.accountId,f.doc.id]);
    expect(changed.rowCount).toBe(1);
    const iterator=(await f.service.readSigningDocument(r.id,token,origin)).pieces[Symbol.asyncIterator]();
    try{await expect(iterator.next()).rejects.toMatchObject({code:'internal_error'});}
    finally{await iterator.return?.();}
    expect((await f.service.listEvidence(f.caller,r.id)).some(e=>e.type==='document_delivered')).toBe(false);
    await expect(f.service.submitSignature(r.id,token,{signature:{method:'typed',typedName:view.signerName},consent:{version:SIGNER_CONSENT_VERSION,accepted:true},documentSha256:view.documentSha256,printedDate:view.printedDate},origin)).rejects.toMatchObject({code:'document_not_opened'});
  }finally{await admin.end();await f.db.close();}
});
