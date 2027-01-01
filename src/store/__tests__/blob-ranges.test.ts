import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { database, databaseUrl } from './database.js';
import { LIMITS } from '../../contract/index.js';

it.skipIf(!databaseUrl)('reads arbitrary bytes in bounded ranges and enforces immutable keys',async()=>{
  const db=await database();
  try{
    const bytes=randomBytes(LIMITS.downloadPieceBytes+123);
    await db.blobs.put('a','file',bytes);
    expect(await db.blobs.size('a','file')).toBe(bytes.length);
    expect(await db.blobs.size('b','file')).toBeNull();
    expect(await db.blobs.readRange('a','file',5,LIMITS.downloadPieceBytes)).toEqual(bytes.subarray(5,5+LIMITS.downloadPieceBytes));
    expect(await db.blobs.readRange('a','file',LIMITS.downloadPieceBytes,123)).toEqual(bytes.subarray(LIMITS.downloadPieceBytes));
    expect(await db.blobs.get('a','file')).toEqual(bytes);
    await expect(db.blobs.get('a','file',10)).rejects.toMatchObject({code:'document_too_large'});
    await db.blobs.put('a','file',bytes);
    await expect(db.blobs.put('a','file',randomBytes(bytes.length))).rejects.toThrow();
  }finally{await db.close();}
});

it.skipIf(!databaseUrl)('an atomic upload fails without saving either new file when the quota would be exceeded',async()=>{
  const db=await database();
  try{
    await db.blobs.put('a','existing',Buffer.alloc(10));
    const files=[{key:'original',bytes:Buffer.alloc(5)},{key:'presented',bytes:Buffer.alloc(6)}];
    const document={accountId:'a',id:'doc_'+'a'.repeat(26),filename:'test.pdf',byteSize:5,pages:[{widthPt:100,heightPt:100}],sha256:'a'.repeat(64),presentedSha256:'b'.repeat(64),createdAt:new Date().toISOString(),blobKey:'original',presentedBlobKey:'presented'};
    await expect(db.blobs.putDocumentUpload(document,files,20)).rejects.toMatchObject({code:'storage_limit'});
    expect(await db.blobs.size('a','original')).toBeNull();
    expect(await db.blobs.size('a','presented')).toBeNull();
    await db.blobs.putDocumentUpload(document,files,0);
    expect(await db.blobs.size('a','presented')).toBe(6);
  }finally{await db.close();}
});
