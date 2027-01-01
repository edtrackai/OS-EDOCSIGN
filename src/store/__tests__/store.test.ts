import { expect, it } from 'vitest';
import { database, databaseUrl } from './database.js';
import { createPostgresStore } from '../index.js';
import type { StoredRequest, EvidenceEvent } from '../../contract/index.js';

it.skipIf(!databaseUrl)('forces account separation and immutable evidence', async()=>{
  const db=await database();
  const {store,blobs,sql}=db;
  const at='2026-01-01T00:00:00.000Z';
  const record:StoredRequest={accountId:'a',request:{id:'r',documentId:'d',title:'Agreement',message:null,senderName:'Sender',status:'in_progress',signers:[],placement:{mode:'signature_page'},metadata:{},expiresAt:at,createdAt:at,sentAt:at,completedAt:null,problem:null,warnings:[],hashes:{original:'a'.repeat(64),presented:'a'.repeat(64),sealed:null,certificate:null,proof:null}},signerSecrets:[],placementRevision:0,placementTokenHash:null,placementTokenExpiresAt:null,placementTokenCreatedAt:null,sealedBlobKey:null,certificateBlobKey:null,proof:null};
  const ev:EvidenceEvent={id:'e',type:'created',occurredAt:at,documentSha256:'a'.repeat(64),signerId:null,apiKeyId:null,ip:null,userAgent:null,statement:null,signature:null,files:null,reason:null};
  try {
    await expect(createPostgresStore(db.adminUrl)).rejects.toThrow('Unsafe database');
    await store.system.insertAccount({id:'a',name:'Account',createdAt:at});
    await blobs.put('a','d',Buffer.from('a'));
    await blobs.put('a','p',Buffer.from('a'));
    await store.forAccount('a',async tx=>{
      await tx.insertDocument({accountId:'a',id:'d',filename:'d.pdf',sha256:'a'.repeat(64),presentedSha256:'a'.repeat(64),byteSize:1,pages:[{widthPt:10,heightPt:10}],createdAt:at,blobKey:'d',presentedBlobKey:'p'});
      await tx.insertRequest(record);
      await tx.appendEvidence('r',ev);
      await tx.beginIdempotent('key','fingerprint',at);
    });
    await store.forAccount('b',async tx=>{
      expect(await tx.getRequest('r')).toBeNull();
      expect(await tx.lockRequest('r')).toBeNull();
      expect(await tx.listEvidence('r')).toEqual([]);
      expect((await tx.listRequests({limit:10})).data).toEqual([]);
      expect(await tx.beginIdempotent('key','other',at)).toBeNull();
      await expect(tx.insertRequest(record)).rejects.toThrow('Account mismatch');
    });
    await blobs.put('a','file',Buffer.from('one'));
    expect(await blobs.get('b','file')).toBeNull();
    await blobs.put('a','file',Buffer.from('one'));
    await expect(blobs.put('a','file',Buffer.from('two'))).rejects.toThrow();
    await sql.query("SELECT set_config('esign.account_id','b',false)");
    expect((await sql.query('SELECT * FROM esign.requests')).rows).toEqual([]);
    await expect(sql.query("INSERT INTO esign.documents VALUES('a','d','{}')")).rejects.toThrow();
    await sql.query("SELECT set_config('esign.account_id','a',false)");
    await expect(sql.query("UPDATE esign.evidence SET data='{}'")).rejects.toThrow();
    await expect(sql.query('DELETE FROM esign.evidence')).rejects.toThrow();
    expect(await store.system.findAccountForRequest('r')).toBe('a');
    expect(await store.system.listExpired(at,10)).toEqual([{accountId:'a',requestId:'r'}]);
  } finally {await db.close();}
});
