import {expect,it} from 'vitest';
import {database,databaseUrl} from './database.js';

it.skipIf(!databaseUrl)('seed 1105: document metadata failure rolls back both uploaded files',async()=>{
  const db=await database();
  try{
    const doc={accountId:'account',id:'doc',filename:'doc.pdf',sha256:'a'.repeat(64),presentedSha256:'a'.repeat(64),byteSize:3,pages:[{widthPt:10,heightPt:10}],createdAt:new Date().toISOString(),blobKey:'original',presentedBlobKey:'presented'};
    await db.store.forAccount(doc.accountId,tx=>tx.insertDocument(doc));
    await expect(db.blobs.putDocumentUpload(doc,[{key:'original',bytes:Buffer.from('PDF')},{key:'presented',bytes:Buffer.from('PDF')}],0)).rejects.toThrow();
    expect(await db.blobs.size(doc.accountId,'original')).toBeNull();
    expect(await db.blobs.size(doc.accountId,'presented')).toBeNull();
  }finally{await db.close();}
});
